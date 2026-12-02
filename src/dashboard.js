// Stock Analyst Dashboard - main application script.
// Data: GET /api/stock/:symbol/full (server.js proxies Yahoo Finance).
// Metrics: every entry in data/metrics-catalog.json, computed in ./metrics.js.
import { buildStockData, buildHistory, closesAt, fmtMoney, pointsFor, higherIsBetter, eventCheck, eventVerdict } from './metrics.js';
import { getMetricDoc, sourceLinks, resolveInputs } from './metric-docs.js';
import { buildProfile, buildUpcoming, buildRecent } from './events.js';

const RECENT_PAGE = 10;
const fmtDay = (t) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const isoDay = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const extLink = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;

// Health tab: order, titles and colours follow the reference design
const HEALTH_SERIES = [
  { id: 'cash-flow', title: 'Cash Flow Health', color: '#6ab04c' },
  { id: 'price-momentum', title: 'Price Momentum', color: '#3b82f6' },
  { id: 'profitability', title: 'Profitability & Balance Sheet Health', color: '#f0883e' },
  { id: 'growth', title: 'Growth Health', color: '#5eead4' },
  { id: 'relative-value', title: 'Relative Value', color: '#e5534b' }
];
// History tab table: default rows. 'health' = average of the category scores, 'raw:*' = saved statement
// values, 'm:<key>' = a catalog metric saved with the period.
const HISTORY_DEFAULT_METRICS = [
  'health', 'raw:TotalRevenue', 'raw:NetIncome', 'raw:EPS', 'm:netProfitMargin', 'm:returnOnEquity',
  'm:fcfMargin', 'm:debtToEquity', 'm:peRatioTTM', 'm:dividendYield'
];
const HISTORY_FIXED_ROWS = [
  { id: 'health', name: 'Health score' },
  { id: 'raw:TotalRevenue', name: 'Revenue' },
  { id: 'raw:NetIncome', name: 'Net income' },
  { id: 'raw:EPS', name: 'EPS (diluted)' }
];
const REGION_NAMES = { th: 'Thailand (SET)', us: 'United States' };

const FALLBACK_COLOR = '#64748b';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ratingClass(score) {
  if (score == null) return 'na';
  if (score >= 4.5) return 'great';
  if (score >= 3.5) return 'good';
  if (score >= 2.5) return 'fair';
  if (score >= 1.5) return 'weak';
  return 'poor';
}

function scoreColor(score) {
  return { great: '#16a34a', good: '#22c55e', fair: '#eab308', weak: '#f97316', poor: '#ef4444', na: '#64748b' }[ratingClass(score)];
}

class StockDashboard {
  constructor() {
    this.$ = (id) => document.getElementById(id);
    this.symbolInput = this.$('symbol-input');
    this.currentStockData = null;
    this.catalog = null;
    this.chart = null;
    this.requestSeq = 0;
    this.historySeq = 0;
    this.history = null;            // { symbol, body, catalog } from /history
    this.historyMetrics = [...HISTORY_DEFAULT_METRICS];
    this.attachEventListeners();
  }

  attachEventListeners() {
    const load = () => {
      const symbol = this.symbolInput.value.trim().toUpperCase();
      if (symbol) this.loadStockData(symbol);
    };
    this.$('load-btn').addEventListener('click', load);
    this.symbolInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(); });

    const reload = () => {
      this.hideError();
      const sym = this.currentStockData?.symbol || this.symbolInput.value.trim().toUpperCase();
      if (sym) this.loadStockData(sym);
    };
    this.$('refresh-btn').addEventListener('click', reload);
    this.$('retry-btn').addEventListener('click', reload);
    this.$('history-retry-btn').addEventListener('click', () => {
      this.history = null;
      this.loadHistory(this.currentStockData?.symbol);
    });
    this.$('history-kind').addEventListener('change', () => this.renderHistoryTab());
    this.$('history-picker-filter').addEventListener('input', () => this.renderHistoryPicker());
    this.$('history-picker-list').addEventListener('change', (e) => {
      const key = e.target?.dataset?.key;
      if (!key) return;
      if (e.target.checked) this.historyMetrics.push(key);
      else this.historyMetrics = this.historyMetrics.filter((k) => k !== key);
      this.renderHistoryTable();
    });
    this.$('history-table').addEventListener('click', (e) => {
      const key = e.target?.dataset?.remove;
      if (!key) return;
      this.historyMetrics = this.historyMetrics.filter((k) => k !== key);
      this.renderHistoryPicker();
      this.renderHistoryTable();
    });
    this.$('close-error').addEventListener('click', () => this.hideError());

    // Delegated, so the category tab buttons added after the catalog loads work too
    this.$('dashboard-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-btn');
      if (btn) this.showTab(btn.dataset.tab);
    });
    this.$('category-links').addEventListener('click', (e) => {
      const a = e.target.closest('a[data-tab]');
      if (!a) return;
      e.preventDefault();
      this.showTab(a.dataset.tab);
    });

    // Event check threshold: saved, recomputes the verdict at once
    const thrInput = this.$('event-threshold');
    if (thrInput) {
      try { const saved = parseFloat(localStorage.getItem('eventThreshold')); if (saved >= 1 && saved <= 6) thrInput.value = String(saved); } catch { /* storage blocked */ }
      const onThr = () => {
        const v = parseFloat(thrInput.value);
        if (v >= 1 && v <= 6) {
          try { localStorage.setItem('eventThreshold', String(v)); } catch { /* storage blocked */ }
        }
        if (this.currentStockData) this.renderEventCheck(this.currentStockData);
      };
      thrInput.addEventListener('input', onThr);
      thrInput.addEventListener('change', onThr);
    }

    // Overview company panels: description toggle, event filters, show more
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest('#desc-toggle')) {
        const p = this.$('company-desc');
        const open = p.classList.toggle('expanded');
        t.closest('#desc-toggle').textContent = open ? 'View less' : 'View more';
      } else if (t.closest('.event-filter')) {
        this.recentFilter = t.closest('.event-filter').dataset.filter;
        this.recentShown = RECENT_PAGE;
        this.renderRecent();
      } else if (t.closest('#events-more')) {
        this.recentShown += RECENT_PAGE;
        this.renderRecent();
      }
    });

    // Click a metric row to show how it is calculated + links to check the data
    document.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const row = e.target.closest('tr.metric-row');
      if (row) this.toggleMetricDetail(row);
    });
  }

  showTab(tab) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c.id === `tab-${tab}`));
    // Chart.js needs a resize after its container becomes visible again
    if (tab === 'overview' && this.chart) this.chart.resize();
    if (tab === 'health' && this.historyChart) this.historyChart.resize();
    if (tab === 'history') this.loadHistory(this.currentStockData?.symbol);
  }

  // ------------------------------------------------------------ state panels
  showError(message) {
    this.$('error-message').textContent = message || 'Unable to load stock data. Please try again.';
    this.$('error-panel').classList.remove('hidden');
  }
  hideError() { this.$('error-panel').classList.add('hidden'); }
  setLoading(on) {
    this.$('loading-panel').classList.toggle('hidden', !on);
    if (on) this.$('no-data-panel').classList.add('hidden');
  }

  // Category display name and colour come from the catalog (fallback: the id)
  catName(id) { return this.catalog?.categories.find((c) => c.id === id)?.name ?? id; }
  catColor(id) { return this.catalog?.categories.find((c) => c.id === id)?.color ?? FALLBACK_COLOR; }

  async getCatalog() {
    if (this.catalog) return this.catalog;
    const r = await fetch('data/metrics-catalog.json');
    if (!r.ok) throw new Error(`Could not load metrics catalog (${r.status})`);
    this.catalog = await r.json();
    this.buildCategoryTabs(this.catalog);
    return this.catalog;
  }

  // One tab button and panel per catalog category, between Overview and Health (runs once)
  buildCategoryTabs(catalog) {
    const bar = this.$('dashboard-tabs');
    const health = this.$('tab-health');
    if (!bar || !health) return;
    const healthBtn = bar.querySelector('.tab-btn[data-tab="health"]');
    for (const c of catalog.categories) {
      if (bar.querySelector(`.tab-btn[data-tab="cat-${c.id}"]`)) continue;
      const btn = document.createElement('button');
      btn.className = 'tab-btn';
      btn.dataset.tab = `cat-${c.id}`;
      btn.textContent = c.name;
      bar.insertBefore(btn, healthBtn);
      const panel = document.createElement('div');
      panel.className = 'tab-content';
      panel.id = `tab-cat-${c.id}`;
      panel.innerHTML = `<div id="cat-${esc(c.id)}-content"></div>`;
      health.parentNode.insertBefore(panel, health);
    }
  }

  async loadStockData(symbol) {
    const seq = ++this.requestSeq; // ignore responses from older clicks
    this.setLoading(true);
    this.hideError();
    try {
      const [catalog, response] = await Promise.all([
        this.getCatalog(),
        fetch(`/api/stock/${encodeURIComponent(symbol)}/full`)
      ]);
      if (!response.ok) {
        let msg = `Failed to fetch stock data (${response.status})`;
        try { msg = (await response.json()).error || msg; } catch { /* keep default */ }
        throw new Error(msg);
      }
      const full = await response.json();
      if (seq !== this.requestSeq) return;
      this.full = full;
      this.history = null;   // History tab reloads for the new symbol
      const data = buildStockData(full, catalog);
      this.currentStockData = data;
      this.peersPending = true;   // fixed-rule scores first; loadSector re-scores against peers
      this.render(data);
      document.dispatchEvent(new CustomEvent('stock:loaded', { detail: { symbol: data.symbol } }));  // watchlist star (src/auth.js)
      this.renderHistory(buildHistory(full, catalog), data);
      this.renderSectorRank(data, null);   // placeholder while peers load
      this.loadSector(data, seq);
      this.loadEvents(data, seq);
      if (this.$('tab-history')?.classList.contains('active')) this.loadHistory(data.symbol);
    } catch (error) {
      if (seq !== this.requestSeq) return;
      if (error.message === 'signin required') return; // src/auth.js shows the sign-in screen
      console.error('Error loading stock data:', error);
      this.showError(error.message || 'Failed to load stock data.');
    } finally {
      if (seq === this.requestSeq) this.setLoading(false);
    }
  }

  // ------------------------------------------------------------ rendering
  render(data) {
    this.renderHeader(data);
    this.renderKeyCards(data);
    this.renderEventCheck(data);
    this.renderCategoryChart(data);
    this.renderTopBottom(data);
    this.$('metrics-coverage').textContent =
      `${data.coverage.available} of ${data.coverage.total} metrics scored for ${data.symbol} · ${this.methodSummary(data)}`;
    this.$('overview-legend').innerHTML = this.scoringLegend(data, false);
    this.$('category-links').innerHTML = data.categories.map((c) =>
      `<a href="#" data-tab="cat-${esc(c.id)}" style="border-left:4px solid ${c.color || FALLBACK_COLOR}">${esc(c.category)} · ${c.categoryScore != null ? c.categoryScore.toFixed(1) : 'N/A'} / 5 · ${c.available} of ${c.total} scored →</a>`).join('');
    for (const c of data.categories) {
      const el = this.$(`cat-${c.id}-content`);
      if (el) el.innerHTML = this.scoringLegend(data, false) + this.categoryTables([c]);
    }

    document.querySelector('.stock-overview').classList.remove('hidden');
    this.$('dashboard-tabs').classList.remove('hidden');
    this.$('dashboard-content').classList.remove('hidden');
    if (this.chart) this.chart.resize();
  }

  // "62 against 12 industry peers (Banks - Regional), 20 by fixed rule" / "fixed rules (peer scores loading…)"
  methodSummary(data) {
    const m = data.methods || {};
    const g = data.peerGroup;
    if (!g) return this.peersPending ? 'fixed rules for now, peer scores loading…' : 'all by fixed rule (no peer group)';
    return `${m.peer} against ${g.count} ${g.type} peers (${g.name}), ${m.hybrid || 0} hybrid (worse of peer and fixed), ${m.fixed} by fixed rule`;
  }

  renderHeader(data) {
    const p = data.price;
    const cur = data.currency;
    this.$('stock-symbol').textContent = data.symbol;
    this.$('stock-name').textContent = data.name;
    this.$('stock-exchange').textContent = [data.exchange, data.sector].filter(Boolean).join(' · ');
    this.$('last-updated').textContent = new Date(data.lastUpdated).toLocaleString();

    const up = (p.change ?? 0) >= 0;
    const sign = up ? '+' : '';
    this.$('price-value').textContent = p.current != null ? `${p.current.toFixed(2)} ${cur}` : 'N/A';
    this.$('price-change-value').textContent = p.change != null ? `${sign}${p.change.toFixed(2)}` : 'N/A';
    this.$('price-change-value').className = `price-change-value ${up ? 'positive' : 'negative'}`;
    this.$('price-change-percent').textContent = p.changePercent != null ? `(${sign}${p.changePercent.toFixed(2)}%)` : '';
    this.$('price-change-percent').className = `price-change-percent ${up ? 'positive' : 'negative'}`;

    const setDetail = (valueId, changeId, value, base) => {
      this.$(valueId).textContent = value != null ? `${value.toFixed(2)} ${cur}` : 'N/A';
      const el = this.$(changeId);
      if (value != null && base) {
        const d = ((value - base) / base) * 100;
        el.textContent = `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
        el.className = `detail-change ${d >= 0 ? 'positive' : 'negative'}`;
      } else {
        el.textContent = '';
        el.className = 'detail-change';
      }
    };
    setDetail('after-hours-price', 'after-hours-change', data.afterHours, p.current);
    // Upside to analyst target
    setDetail('fair-value', 'fair-value-discount', data.fairValue, p.current);

    this.$('market-cap').textContent = p.marketCap != null ? fmtMoney(p.marketCap, cur) : 'N/A';
    this.$('volume').textContent = p.volume != null ? fmtMoney(p.volume) : 'N/A';
  }

  setBadge(id, score, text) {
    const el = this.$(id);
    const cls = ratingClass(score);
    el.className = `metric-rating ${cls}`;
    el.textContent = text ?? (cls === 'na' ? 'N/A' : cls[0].toUpperCase() + cls.slice(1));
  }

  renderKeyCards(data) {
    const h = data.overallHealth;
    const cat = Object.fromEntries(data.categories.map((c) => [c.id, c.categoryScore]));
    const fmt = (s) => (s != null ? `${s.toFixed(1)} / 5` : 'N/A');

    this.$('health-score-value').textContent = fmt(h.score);
    this.setBadge('health-score-rating', h.score);
    this.$('health-grade-value').textContent = h.grade;
    this.setBadge('health-grade-rating', h.score);
    this.$('health-recommendation-value').textContent = h.rating;
    this.setBadge('health-recommendation-rating', h.score);
    const a = data.analyst;
    this.$('analyst-consensus').textContent = a.key
      ? `Analysts: ${a.key.replace(/_/g, ' ')}${a.count ? ` (${a.count})` : ''}`
      : '';

    this.$('health-growth-value').textContent = fmt(cat.growth);
    this.setBadge('health-growth-rating', cat.growth);
    this.$('health-value-value').textContent = fmt(cat['relative-value']);
    this.setBadge('health-value-rating', cat['relative-value']);
  }

  renderCategoryChart(data) {
    const cats = data.categories.filter((c) => c.categoryScore != null);
    const canvas = this.$('category-chart');
    if (!window.Chart || !canvas) return;
    if (this.chart) this.chart.destroy();
    this.chart = new window.Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: cats.map((c) => `${c.category} (${c.available}/${c.total})`),
        datasets: [{
          label: 'Category score',
          data: cats.map((c) => c.categoryScore),
          backgroundColor: cats.map((c) => (c.color || FALLBACK_COLOR) + '66'),
          borderColor: cats.map((c) => c.color || FALLBACK_COLOR),
          borderWidth: 2,
          borderRadius: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        onClick: (evt, elements) => { if (elements[0]) this.showTab(`cat-${cats[elements[0].index].id}`); },
        onHover: (evt, elements) => { if (evt.native?.target) evt.native.target.style.cursor = elements.length ? 'pointer' : 'default'; },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => `Score: ${ctx.raw.toFixed(1)} / 5` } }
        },
        scales: {
          y: { beginAtZero: true, max: 5, ticks: { stepSize: 1 }, grid: { color: 'rgba(255,255,255,0.1)' } },
          x: { grid: { display: false } }
        }
      }
    });
  }

  renderTopBottom(data) {
    const all = [];
    for (const c of data.categories) for (const m of c.metrics) if (m.score != null) all.push({ ...m, category: c.category });
    // the same metric key can appear in two categories; keep one entry per key
    const seen = new Set();
    const unique = all.filter((m) => (seen.has(m.key) ? false : seen.add(m.key)));
    const sorted = unique.sort((a, b) => b.score - a.score);
    const item = (m, i, color) => `
      <div class="metric-item" style="background:var(--bg-primary);border-radius:8px;padding:0.8rem 1rem;border-left:3px solid ${scoreColor(m.score)};margin-bottom:0.5rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:1rem;">
          <span style="color:${color};font-weight:600;">#${i + 1} ${esc(m.name)}</span>
          <span style="color:${scoreColor(m.score)};font-weight:700;font-family:var(--font-mono);">${m.score.toFixed(1)}/5</span>
        </div>
        <div style="color:var(--text-secondary);font-size:0.85rem;">${esc(m.display)} · ${esc(m.category)}</div>
      </div>`;
    const empty = '<p style="color:var(--text-secondary);">No scored metrics</p>';
    this.$('top-metrics-list').innerHTML = sorted.length ? sorted.slice(0, 5).map((m, i) => item(m, i, 'var(--accent-green)')).join('') : empty;
    this.$('bottom-metrics-list').innerHTML = sorted.length
      ? sorted.slice(-5).reverse().map((m, i) => item(m, i, 'var(--accent-red)')).join('')
      : empty;
  }

  // ------------------------------------------------------------ Health tab
  renderHistory(points, data) {
    const canvas = this.$('history-chart');
    if (!window.Chart || !canvas) return;
    this.lastHistoryPoints = points;   // kept so the chart can be redrawn (e.g. by the tests) without refetching
    if (this.historyChart) this.historyChart.destroy();
    const labels = points.map((p) => p.date);
    // Close price overlay (left axis), off by default, choice kept in the browser across stocks and reloads
    let showClose = false;
    try { showClose = localStorage.getItem('healthShowClose') === '1'; } catch { /* storage blocked */ }
    const closeLabel = `Close${data.currency ? ` (${data.currency})` : ''}`;
    const CLOSE = HEALTH_SERIES.length; // dataset index after the score lines
    this.historyChart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [...HEALTH_SERIES.map((s) => ({
          label: s.title,
          data: points.map((p) => p.scores[this.catName(s.id)]),
          borderColor: s.color,
          backgroundColor: s.color,
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.25,
          spanGaps: false
        })), {
          label: closeLabel, isClose: true,
          data: closesAt(this.full?.chart, points),   // null = gap, never zero
          yAxisID: 'y1', borderColor: '#8b949e', backgroundColor: '#8b949e',
          borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 3, tension: 0.2, spanGaps: false, hidden: !showClose
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => (points[items[0].dataIndex].live ? `${items[0].label} (today)` : `Month end ${items[0].label}`),
              // close: "Close (USD): 228.52"; scores keep 2 decimals as before
              label: (ctx) => ` ${ctx.dataset.label}: ${ctx.raw == null ? 'n/a' : ctx.raw.toFixed(2)}`
            }
          }
        },
        scales: {
          y: {
            min: 0, max: 5, position: 'right',
            ticks: { stepSize: 1, color: '#c9d1d9' },
            grid: { color: 'rgba(255,255,255,0.12)' }, border: { display: false }
          },
          y1: { position: 'left', display: showClose, ticks: { color: '#8b949e' }, grid: { display: false }, border: { display: false } },
          x: {
            grid: { display: false },
            ticks: {
              color: '#c9d1d9', autoSkip: false, maxRotation: 0,
              // one label per year, at each January
              callback: (v, i) => (labels[i]?.slice(5, 7) === '01' ? labels[i].slice(0, 4) : null)
            }
          }
        }
      }
    });

    this.$('history-legend').innerHTML = HEALTH_SERIES.map((s, i) =>
      `<span class="legend-pill" data-i="${i}"><span class="dot" style="background:${s.color}"></span>${esc(s.title)}</span>`).join('') +
      `<span class="legend-pill legend-pill-close${showClose ? '' : ' off'}" data-close="1" role="button" tabindex="0" aria-pressed="${showClose}" title="Show the close price on a left axis"><span class="dot" style="background:#8b949e"></span>Close price</span>`;
    const closePill = this.$('history-legend').querySelector('.legend-pill-close');
    const toggleClose = () => {
      const on = !this.historyChart.isDatasetVisible(CLOSE);
      this.historyChart.setDatasetVisibility(CLOSE, on);
      this.historyChart.options.scales.y1.display = on;
      closePill.classList.toggle('off', !on);
      closePill.setAttribute('aria-pressed', String(on));
      try { localStorage.setItem('healthShowClose', on ? '1' : '0'); } catch { /* storage blocked */ }
      this.historyChart.update();
    };
    closePill.addEventListener('click', toggleClose);
    closePill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleClose(); } });
    this.$('history-legend').querySelectorAll('.legend-pill:not(.legend-pill-close)').forEach((pill) => {
      pill.addEventListener('click', () => {
        const i = Number(pill.dataset.i);
        const visible = this.historyChart.isDatasetVisible(i);
        this.historyChart.setDatasetVisibility(i, !visible);
        pill.classList.toggle('off', visible);
        this.historyChart.update();
      });
    });

    const first = points.find((p) => Object.values(p.scores).some((v) => v != null));
    this.$('history-note').textContent =
      `Each point re-scores ${data.symbol} with the same ${data.coverage.total} catalog metrics as of that month end, ` +
      `using only prices up to that day and financial statements already published by then (annual reports counted 75 days after ` +
      `fiscal year end). Statement-based lines move once per fiscal year because Yahoo provides 4 fiscal years; ` +
      `Price Momentum moves monthly.${first ? ` History starts ${first.date}.` : ''} Last point is today. ` +
      `The history always uses the fixed rules, because past values of the peers are not available, so it can differ from the peer scores above. ` +
      `Close price (toggle "Close price") is the last close on or before each month end, on the left axis.`;
  }

  // ------------------------------------------------------------ History tab
  async loadHistory(symbol) {
    if (!symbol) return;
    if (this.history?.symbol === symbol) { this.resizeHistoryCharts(); return; }
    const seq = ++this.historySeq;
    this.historyKindTouched = false;
    const show = (loading, error) => {
      this.$('history-tab-loading').classList.toggle('hidden', !loading);
      this.$('history-tab-error').classList.toggle('hidden', !error);
      if (error) this.$('history-tab-error-message').textContent = error;
      if (loading || error) this.$('history-tab-body').classList.add('hidden');
    };
    show(true, null);
    try {
      const [catalog, response] = await Promise.all([
        this.getCatalog(),
        fetch(`/api/stock/${encodeURIComponent(symbol)}/history`)
      ]);
      if (!response.ok) {
        let msg = `Failed to fetch history (${response.status})`;
        try { msg = (await response.json()).error || msg; } catch { /* keep default */ }
        throw new Error(msg);
      }
      const body = await response.json();
      if (seq !== this.historySeq || this.currentStockData?.symbol !== symbol) return;
      this.history = { symbol, body, catalog };
      show(false, null);
      this.$('history-tab-body').classList.remove('hidden');
      this.renderHistoryTab();
    } catch (error) {
      if (seq !== this.historySeq) return;
      if (error.message === 'signin required') { show(false, null); return; }
      console.error('Error loading history:', error);
      show(false, error.message || 'Failed to load history.');
    }
  }

  resizeHistoryCharts() {
    this.histCatChart?.resize();
    this.histPriceChart?.resize();
  }

  renderHistoryTab() {
    const h = this.history;
    if (!h) return;
    const body = h.body;
    // quarterly by default; fall back to annual when no quarter is saved
    const kindSel = this.$('history-kind');
    const hasQ = body.periods.some((p) => p.kind === 'quarterly');
    const hasA = body.periods.some((p) => p.kind === 'annual');
    if (!this.historyKindTouched && !hasQ && hasA) kindSel.value = 'annual';
    this.historyKindTouched = true;
    this.histPeriods = body.periods.filter((p) => p.kind === kindSel.value);

    this.renderHistoryCategories();
    this.renderHistoryPicker();
    this.renderHistoryTable();
    this.renderHistoryPrice();
    this.$('history-tab-note').textContent = body.note ||
      'Statement history builds up from the first capture: Yahoo returns only 4 fiscal years and 5 quarters.';
  }

  renderHistoryCategories() {
    const canvas = this.$('hist-category-chart');
    if (this.histCatChart) { this.histCatChart.destroy(); this.histCatChart = null; }
    const periods = this.histPeriods;
    this.$('hist-category-legend').innerHTML = '';
    if (!window.Chart || !canvas) return;
    if (!periods.length) {
      this.$('hist-category-legend').innerHTML = '<span class="health-note">No saved periods yet for this symbol.</span>';
      return;
    }
    const cats = this.history.catalog.categories.map((c) => ({ name: c.name, color: c.color || FALLBACK_COLOR }));
    this.histCatChart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: periods.map((p) => p.period),
        datasets: cats.map(({ name, color }) => {
          return {
            label: name,
            data: periods.map((p) => p.categoryScores?.[name] ?? null),   // null = gap, not zero
            borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 3, tension: 0.25, spanGaps: false
          };
        })
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${ctx.raw == null ? 'n/a' : ctx.raw.toFixed(2)}` } }
        },
        scales: {
          y: { min: 0, max: 5, position: 'right', ticks: { stepSize: 1, color: '#c9d1d9' }, grid: { color: 'rgba(255,255,255,0.12)' }, border: { display: false } },
          x: { grid: { display: false }, ticks: { color: '#c9d1d9' } }
        }
      }
    });
    this.$('hist-category-legend').innerHTML = cats.map(({ name, color }, i) =>
      `<span class="legend-pill" data-i="${i}"><span class="dot" style="background:${color}"></span>${esc(name)}</span>`).join('');
    this.$('hist-category-legend').querySelectorAll('.legend-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const i = Number(pill.dataset.i);
        const visible = this.histCatChart.isDatasetVisible(i);
        this.histCatChart.setDatasetVisibility(i, !visible);
        pill.classList.toggle('off', visible);
        this.histCatChart.update();
      });
    });
  }

  // Every row the table can show: the fixed rows plus each distinct catalog metric
  historyRowDefs() {
    const rows = [...HISTORY_FIXED_ROWS];
    const seen = new Set();
    for (const cat of this.history.catalog.categories) {
      for (const m of cat.metrics) {
        if (seen.has(m.key)) continue;
        seen.add(m.key);
        rows.push({ id: `m:${m.key}`, name: m.name });
      }
    }
    return rows;
  }

  renderHistoryPicker() {
    if (!this.history) return;
    const q = this.$('history-picker-filter').value.trim().toLowerCase();
    this.$('history-picker-list').innerHTML = this.historyRowDefs()
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .map((r) => `<label><input type="checkbox" data-key="${esc(r.id)}"${this.historyMetrics.includes(r.id) ? ' checked' : ''}>${esc(r.name)}</label>`)
      .join('');
  }

  // One cell: formatted text, or null when the Period has no value (shown as a gap)
  historyCell(period, id, currency) {
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    if (id === 'health') {
      const vals = Object.values(period.categoryScores || {}).filter((v) => num(v) != null);
      return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : null;
    }
    if (id.startsWith('raw:')) {
      const key = id.slice(4);
      const v = key === 'EPS' ? (num(period.raw?.DilutedEPS) ?? num(period.raw?.BasicEPS)) : num(period.raw?.[key]);
      if (v == null) return null;
      return key === 'EPS' ? v.toFixed(2) : fmtMoney(v, currency || '');
    }
    const m = period.metrics?.[id.slice(2)];
    if (!m || m.value == null) return null;
    return m.display ?? String(m.value);
  }

  renderHistoryTable() {
    if (!this.history) return;
    const periods = this.histPeriods || [];
    const defs = new Map(this.historyRowDefs().map((r) => [r.id, r]));
    const rows = this.historyMetrics.filter((id) => defs.has(id));
    const cur = this.history.body.currency;
    if (!periods.length) {
      this.$('history-table').innerHTML = '<tbody><tr><td>No saved periods yet for this symbol.</td></tr></tbody>';
      return;
    }
    const head = `<thead><tr><th>Metric</th>${periods.map((p) => `<th title="${esc(p.fiscalLabel || '')}">${esc(p.period)}</th>`).join('')}</tr></thead>`;
    const bodyHtml = rows.map((id) => {
      const cells = periods.map((p) => {
        const v = this.historyCell(p, id, cur);
        return v == null ? '<td class="gap" title="No value for this period">–</td>' : `<td>${esc(v)}</td>`;
      }).join('');
      return `<tr data-row="${esc(id)}"><td>${esc(defs.get(id).name)}<button type="button" class="hist-remove" data-remove="${esc(id)}" aria-label="Remove ${esc(defs.get(id).name)}">×</button></td>${cells}</tr>`;
    }).join('');
    this.$('history-table').innerHTML = `${head}<tbody>${bodyHtml}</tbody>`;
  }

  // Price Momentum over the whole 10-year daily series, plus the close price for context
  renderHistoryPrice() {
    const canvas = this.$('hist-price-chart');
    if (this.histPriceChart) { this.histPriceChart.destroy(); this.histPriceChart = null; }
    const series = this.history.body.priceSeries || [];
    if (!window.Chart || !canvas || !series.length) return;

    // Price Momentum scores come from the same engine as the Health tab, fed with the 10-year chart
    const chart = {
      meta: { symbol: this.history.body.symbol, currency: this.history.body.currency },
      timestamp: series.map((s) => s.t),
      indicators: { quote: [{
        open: series.map((s) => s.open), high: series.map((s) => s.high), low: series.map((s) => s.low),
        close: series.map((s) => s.close), volume: series.map((s) => s.volume)
      }] }
    };
    let points = [];
    try { points = buildHistory({ chart }, this.history.catalog, { months: 120 }); }
    catch (e) { console.error('Price Momentum history failed:', e); }

    const labels = series.map((s) => s.date);
    const momentum = labels.map(() => null);
    for (const p of points) {
      const score = p.scores[this.catName('price-momentum')];
      if (score == null) continue;
      let i = series.length - 1;
      while (i > 0 && series[i].t > p.t) i--;   // last trading day at or before the point
      momentum[i] = score;
    }

    this.histPriceChart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'Price Momentum (score)', data: momentum, yAxisID: 'y', borderColor: this.catColor('price-momentum'), backgroundColor: this.catColor('price-momentum'), borderWidth: 2, pointRadius: 0, spanGaps: true, tension: 0.2 },
          { label: `Close${this.history.body.currency ? ` (${this.history.body.currency})` : ''}`, data: series.map((s) => s.close), yAxisID: 'y1', borderColor: '#8b949e', borderWidth: 1, pointRadius: 0, spanGaps: false }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: '#c9d1d9' } } },
        scales: {
          y: { min: 0, max: 5, position: 'left', ticks: { stepSize: 1, color: '#c9d1d9' }, grid: { color: 'rgba(255,255,255,0.12)' } },
          y1: { position: 'right', ticks: { color: '#8b949e' }, grid: { display: false } },
          x: { grid: { display: false }, ticks: { color: '#c9d1d9', autoSkip: false, maxRotation: 0, callback: (v, i) => (labels[i]?.slice(5, 10) === '01-02' || (i > 0 && labels[i].slice(0, 4) !== labels[i - 1].slice(0, 4)) ? labels[i].slice(0, 4) : null) } }
        }
      }
    });
  }

  // ------------------------------------------------------------ Overview company panels
  setCompanyBody(id, html) {
    const el = this.$(id)?.querySelector('.company-body');
    if (el) el.innerHTML = html;
  }

  async loadEvents(data, seq) {
    const loading = '<p class="company-muted">Loading…</p>';
    ['company-profile', 'upcoming-events', 'recent-events'].forEach((id) => this.setCompanyBody(id, loading));
    this.recent = null;
    this.renderEventNews();
    try {
      const r = await fetch(`/api/stock/${encodeURIComponent(data.symbol)}/events`);
      const ev = await r.json();
      if (seq !== this.requestSeq) return;
      if (!r.ok) throw new Error(ev.error || `HTTP ${r.status}`);
      const now = Math.floor(Date.now() / 1000);
      this.renderProfile(buildProfile(ev));
      this.renderUpcoming(buildUpcoming(ev, now));
      this.recent = buildRecent(ev, now);
      this.recentFilter = 'all';
      this.recentShown = RECENT_PAGE;
      this.renderRecent();
      this.renderEventNews();
    } catch (e) {
      if (seq !== this.requestSeq) return;
      this.renderEventNews('Company events unavailable, so news could not be checked.');
      const msg = `<p class="company-muted">Company events unavailable (${esc(e.message)}).</p>`;
      ['company-profile', 'upcoming-events', 'recent-events'].forEach((id) => this.setCompanyBody(id, msg));
    }
  }

  eventThreshold() {
    const v = parseFloat(this.$('event-threshold')?.value);
    return v >= 1 && v <= 6 ? v : 2.5;
  }

  renderEventCheck(data) {
    const body = this.$('event-check-body');
    if (!body || !this.full) return;
    const check = eventCheck(this.full, { threshold: this.eventThreshold() });
    const verdict = eventVerdict(check, data?.overallHealth?.score ?? null);
    this.eventCheckResult = { check, verdict };
    const pct = (v) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`;
    const x = (v) => `${Math.abs(v).toFixed(1)}×`;
    const lines = [];
    if (check.change1d != null) {
      lines.push(`<p class="event-line" data-line="1d">1 day: ${pct(check.change1d)}${check.move1d != null ? ` (${x(check.move1d)} its normal daily move)` : ''}</p>`);
    }
    if (check.change5d != null) {
      let t = `5 days: ${pct(check.change5d)}${check.move5d != null ? ` (${x(check.move5d)} its normal 5-day move)` : ''}`;
      if (check.excess5d != null) {
        const mkt = check.change5d - check.excess5d;
        t += `; market ${pct(mkt)} over the same days (stock-specific ${check.excess5d >= 0 ? '+' : '−'}${Math.abs(check.excess5d).toFixed(1)} pp)`;
      }
      lines.push(`<p class="event-line" data-line="5d">${t}</p>`);
    }
    if (!lines.length) lines.push('<p class="event-line">Not enough price history for a 1-day or 5-day move.</p>');
    if (check.volumeSpike != null) lines.push(`<p class="event-line" data-line="volume">Volume ${x(check.volumeSpike)} the 30-day average</p>`);
    if (check.normalMove != null) lines.push(`<p class="event-line" data-line="normal">Normal daily move (σ): ${check.normalMove.toFixed(2)}%</p>`);
    if (check.reason) lines.push(`<p class="event-line event-reason" data-line="reason">Multiples of the normal move are not shown: ${esc(check.reason)}.</p>`);
    body.innerHTML = lines.join('');
    const v = this.$('event-check-verdict');
    v.className = `event-verdict ${verdict.level}`;
    v.innerHTML = `<span class="event-verdict-text">${esc(verdict.text)}</span>${verdict.marketNote ? `<span class="event-market-note">${esc(verdict.marketNote)}</span>` : ''}`;
    this.renderEventNews();
  }

  // News and events dated within the last 5 trading days (start = 5th-last chart timestamp)
  renderEventNews(errorMsg) {
    const el = this.$('event-check-news');
    if (!el) return;
    if (errorMsg) { el.innerHTML = `<p class="company-muted">${esc(errorMsg)}</p>`; return; }
    if (!this.recent) { el.innerHTML = '<p class="company-muted">Loading news and events…</p>'; return; }
    const q = this.full?.chart?.indicators?.quote?.[0]?.close || [];
    const ts = (this.full?.chart?.timestamp || []).filter((t, i) => q[i] != null && Number.isFinite(q[i]));
    const start = ts.length ? ts[Math.max(0, ts.length - 5)] : null;
    const dayStart = start == null ? null : Math.floor(start / 86400) * 86400;
    const items = dayStart == null ? [] : this.recent.items.filter((i) => i.date >= dayStart);
    const sym = this.currentStockData?.symbol || this.full?.symbol || '';
    const yahoo = `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/`;
    if (!items.length) { el.innerHTML = '<p class="company-muted" data-empty="1">No news or events in the last 5 trading days</p>'; return; }
    el.innerHTML = `<h3>News and events in the last 5 trading days</h3><ul>${items.map((i) => {
      const label = i.type === 'news' ? i.title : i.type === 'dividend' ? `Dividend ${i.amount} ${i.currency}`.trim() : i.title;
      const meta = [i.dateLabel, i.type === 'news' ? i.publisher : i.type].filter(Boolean).join(' · ');
      return `<li data-type="${esc(i.type)}">${extLink(i.type === 'news' ? i.link : yahoo, label)} <span class="company-muted">${esc(meta)}</span></li>`;
    }).join('')}</ul>`;
  }

  renderProfile(p) {
    const na = '<span class="na-text">Not reported</span>';
    const desc = p.description
      ? `<p class="company-desc" id="company-desc">${esc(p.description)}</p><button class="link-btn" id="desc-toggle" type="button">View more</button>`
      : `<p class="company-muted">Description not reported by Yahoo for ${esc(p.name)}.</p>`;
    this.setCompanyBody('company-profile', `
      ${desc}
      <dl class="company-facts">
        <div><dt>Sector</dt><dd>${p.sector ? esc(p.sector) : na}</dd></div>
        <div><dt>Industry</dt><dd>${p.industry ? esc(p.industry) : na}</dd></div>
        <div><dt>Website</dt><dd>${p.website ? extLink(p.website, p.website.replace(/^https:\/\/(www\.)?/i, '').replace(/\/$/, '')) : na}</dd></div>
        <div><dt>Employees</dt><dd>${p.employees != null ? esc(p.employees.toLocaleString('en-US')) : na}</dd></div>
      </dl>
      <div class="company-links">Check: ${p.links.map((l) => extLink(l.url, `${l.label} ↗`)).join('')}</div>`);
  }

  renderUpcoming(u) {
    const BADGE = { confirmed: 'Confirmed', 'yahoo-estimate': 'Yahoo estimate', estimated: 'Estimated' };
    const days = (n) => (n === 0 ? 'today' : n === 1 ? 'in 1 day' : `in ${n} days`);
    const range = (x, money) => {
      if (!x) return null;
      const f = (v) => (money ? fmtMoney(v, x.currency) : `${v.toFixed(2)} ${x.currency}`);
      const lowHigh = Number.isFinite(x.low) && Number.isFinite(x.high) && f(x.low) !== f(x.high) ? ` (range ${f(x.low)} – ${f(x.high)})` : '';
      return `${f(x.avg)}${lowHigh}`;
    };
    const items = [];
    const e = u.earnings;
    if (e) {
      const eps = range(e.eps, false), rev = range(e.revenue, true);
      items.push(`
        <div class="upcoming-item" data-type="earnings" data-date="${isoDay(e.date)}" data-status="${esc(e.status)}">
          <div class="upcoming-top">
            <span class="upcoming-label">Earnings report${e.forQuarterEnd ? ` <span class="company-muted">· period ending ${esc(e.forQuarterEnd)}</span>` : ''}</span>
            <span class="event-badge ${esc(e.status)}" title="${esc(e.rule)}">${esc(BADGE[e.status] || e.status)}</span>
          </div>
          <div class="upcoming-date">${esc(fmtDay(e.date))}${e.dateEnd ? ` – ${esc(fmtDay(e.dateEnd))}` : ''} <span class="company-muted">(${esc(days(e.daysAway))})</span></div>
          <div class="upcoming-meta">
            <span>EPS estimate: ${eps ? `<b>${esc(eps)}</b>` : '<span class="na-text">Not reported</span>'}</span>
            <span>Revenue estimate: ${rev ? `<b>${esc(rev)}</b>` : '<span class="na-text">Not reported</span>'}</span>
          </div>
          ${e.status !== 'confirmed' ? `<div class="upcoming-rule">${esc(e.rule)}</div>` : ''}
        </div>`);
    }
    for (const d of u.dividends) {
      items.push(`
        <div class="upcoming-item" data-type="${esc(d.type)}" data-date="${isoDay(d.date)}">
          <div class="upcoming-top">
            <span class="upcoming-label">${d.type === 'exDividend' ? 'Ex-dividend date' : 'Dividend payment date'}</span>
            <span class="event-badge confirmed" title="From the Yahoo Finance calendar">Announced</span>
          </div>
          <div class="upcoming-date">${esc(fmtDay(d.date))} <span class="company-muted">(${esc(days(d.daysAway))})</span></div>
        </div>`);
    }
    if (!u.dividends.length) {
      items.push(`
        <div class="upcoming-item" data-type="no-dividend">
          <div class="upcoming-top"><span class="upcoming-label">Dividend</span></div>
          <div class="upcoming-meta"><span class="na-text">No upcoming dividend date announced.</span>
            ${u.lastDividend ? `<span>Last dividend: <b>${esc(u.lastDividend.amount.toFixed(2))} ${esc(u.lastDividend.currency)}</b>, ex-date ${esc(fmtDay(u.lastDividend.date))}</span>` : ''}</div>
        </div>`);
    }
    this.setCompanyBody('upcoming-events', `
      ${items.length ? `<div class="upcoming-list">${items.join('')}</div>` : '<p class="company-muted">No upcoming events reported.</p>'}
      ${!u.calendarAvailable ? '<p class="company-muted">Yahoo earnings calendar unavailable; dates above are estimates only.</p>' : ''}
      <div class="company-links">Check dates: ${u.links.map((l) => extLink(l.url, `${l.label} ↗`)).join('')}</div>`);
  }

  renderRecent() {
    const r = this.recent;
    const card = this.$('recent-events');
    card.querySelectorAll('.event-filter').forEach((b) => b.classList.toggle('active', b.dataset.filter === (this.recentFilter || 'all')));
    if (!r) return;
    const TAG = { earnings: 'Earnings', dividend: 'Dividend', split: 'Split', news: 'News' };
    const f = this.recentFilter || 'all';
    // "Dividends" filter also shows splits (both are corporate actions).
    // "All" keeps only the 4 newest headlines so results and dividends are not pushed off the list.
    const NEWS_IN_ALL = 4;
    let newsSeen = 0;
    const list = r.items.filter((i) => {
      if (f === 'all') return i.type !== 'news' || ++newsSeen <= NEWS_IN_ALL;
      return i.type === f || (f === 'dividend' && i.type === 'split');
    });
    const hiddenNews = f === 'all' ? Math.max(0, r.counts.news - NEWS_IN_ALL) : 0;
    const shown = list.slice(0, this.recentShown);
    const row = (i) => {
      let title = esc(i.title), detail = '';
      if (i.type === 'earnings') {
        const v = (x) => (x == null ? 'n/a' : `${x.toFixed(2)}`);
        const s = i.surprise == null ? '' : ` · surprise <span class="${i.beat ? 'beat' : 'miss'}">${i.surprise >= 0 ? '+' : ''}${i.surprise.toFixed(1)}% ${i.beat ? 'beat' : 'miss'}</span>`;
        detail = `${esc(i.dateLabel)} · EPS actual <b>${esc(v(i.epsActual))}</b> vs estimate ${esc(v(i.epsEstimate))} ${esc(i.currency)}${s}`;
      } else if (i.type === 'dividend') {
        // up to 4 decimals for small payouts, without trailing zeros (0.38, not 0.3800)
        const amt = i.amount.toFixed(i.amount < 1 ? 4 : 2).replace(/(\.\d\d\d*?)0+$/, '$1');
        title = `Dividend ${esc(amt)} ${esc(i.currency)} per share`;
        detail = esc(i.dateLabel);
      } else if (i.type === 'split') {
        detail = 'Share count changed; past prices are adjusted';
      } else if (i.type === 'news') {
        title = extLink(i.link, i.title);
        detail = esc(i.publisher || 'Yahoo Finance');
      }
      return `<li class="event-item" data-type="${esc(i.type)}" data-date="${isoDay(i.date)}">
          <span class="event-date">${esc(fmtDay(i.date))}</span>
          <span class="event-tag ${esc(i.type)}">${esc(TAG[i.type])}</span>
          <div><div class="event-title">${title}</div><div class="event-detail">${detail}</div></div>
        </li>`;
    };
    const notes = [];
    if (!r.earningsAvailable) notes.push('Earnings results not reported by Yahoo.');
    if (!r.dividendsAvailable) notes.push('Dividend history unavailable.');
    if ((f === 'all' || f === 'news') && r.counts.news === 0) {
      notes.push(r.newsAvailable ? `No recent news on Yahoo Finance${r.newsQuery ? ` (searched “${esc(r.newsQuery)}”)` : ''}.` : 'News unavailable.');
    }
    this.setCompanyBody('recent-events', `
      ${shown.length ? `<ul class="event-list">${shown.map(row).join('')}</ul>` : '<p class="company-muted" style="margin-top:0.8rem">No events in this category.</p>'}
      ${list.length > shown.length ? `<button class="link-btn event-more" id="events-more" type="button">Show more (${list.length - shown.length})</button>` : ''}
      ${hiddenNews ? `<p class="company-muted" style="margin-top:0.4rem">${hiddenNews} more headline${hiddenNews > 1 ? 's' : ''} under <b>News</b>.</p>` : ''}
      ${notes.length ? `<p class="company-muted" style="margin-top:0.6rem">${notes.join(' ')}</p>` : ''}
      <p class="company-muted" style="margin-top:0.4rem;font-size:0.76rem">Earnings results: last 4 quarters (dated by quarter end). Dividends: last 12 months. Splits: last 10 years. News: latest Yahoo Finance headlines.</p>`);
  }

  async loadSector(data, seq) {
    try {
      const r = await fetch(`/api/stock/${encodeURIComponent(data.symbol)}/sector`);
      const sector = await r.json();
      if (seq !== this.requestSeq) return;
      if (!r.ok) throw new Error(sector.error || `HTTP ${r.status}`);
      this.peersPending = false;
      let scoredData = data;
      if (sector.available && sector.peerValues) {
        if (sector.sectorPE) this.full = { ...this.full, sectorPE: sector.sectorPE };   // peers' price and TTM EPS for Relative P/E
        scoredData = buildStockData(this.full, this.catalog, { peers: { values: sector.peerValues, group: sector.group } });
        this.currentStockData = scoredData;
      }
      this.render(scoredData);
      this.renderSectorRank(scoredData, sector);
    } catch (e) {
      if (seq !== this.requestSeq) return;
      this.peersPending = false;
      this.render(data);
      this.renderSectorRank(data, { available: false, reason: `Peers unavailable (${e.message})` });
    }
  }

  renderSectorRank(data, sector) {
    const own = Object.fromEntries(data.categories.map((c) => [c.category, c.categoryScore]));
    const pos = (v) => `${Math.max(0, Math.min(5, v)) / 5 * 100}%`;
    const g = sector?.group || { type: 'sector', name: sector?.sector };
    const where = sector?.available ? `${esc(g.name)} (${esc(g.type)}) · ${esc(REGION_NAMES[sector.region] || sector.region)}` : '';

    this.$('sector-rank-content').innerHTML = HEALTH_SERIES.map((s) => {
      const score = own[this.catName(s.id)];
      const st = sector?.available ? sector.stats[this.catName(s.id)] : null;
      let sub, track, labels;
      if (!sector) {
        sub = 'Peer Rank · loading peers…';
      } else if (!sector.available || !st || st.count === 0) {
        sub = `Peer Rank · ${esc(sector.reason || 'not available')}`;
      } else {
        sub = `Peer Rank · <b>#${st.rank ?? '–'} of ${st.count}</b> in ${where}`;
      }
      const min = st?.min ?? null, max = st?.max ?? null;
      track = `<div class="rank-track">` +
        (min != null && max != null ? `<div class="rank-range" style="left:${pos(min)};width:calc(${pos(max)} - ${pos(min)});background:${s.color}"></div>` : '') +
        (score != null ? `<div class="rank-marker" style="left:${pos(score)}">${score.toFixed(2)}</div>` : '') +
        `</div>`;
      labels = min != null && max != null
        ? `<div class="rank-labels"><span style="left:${pos(min)}">${min.toFixed(2)}</span><span class="max" style="left:${pos(max)}">${max.toFixed(2)}</span></div>`
        : `<div class="rank-labels"></div>`;
      return `<div class="rank-row ${!sector ? 'loading' : ''}" data-category="${esc(s.id)}">
          <div class="rank-title">${esc(s.title)}</div>
          <div class="rank-sub">${sub}</div>
          ${track}${labels}
        </div>`;
    }).join('');

    const peersEl = this.$('sector-peers-content');
    if (!sector) { peersEl.innerHTML = '<p class="health-note">Scoring the largest companies in the same industry or sector…</p>'; return; }
    if (!sector.available) { peersEl.innerHTML = `<p class="health-note">${esc(sector.reason)}</p>`; return; }
    const peers = [...sector.peers].sort((a, b) => (b.health ?? -1) - (a.health ?? -1));
    const cell = (v) => `<td class="num" style="color:${scoreColor(v)}">${v != null ? v.toFixed(1) : '–'}</td>`;
    peersEl.innerHTML = `
      <p class="health-note" style="margin:0 0 0.75rem">${peers.length} largest ${where} companies by market cap. Each is scored against the others (the peer group used for every score above). Bar range above = lowest to highest peer score. <a href="glossary.html#scoring" target="_blank" rel="noopener">How peer scoring works</a></p>
      <table class="metrics-table peers-table">
        <thead><tr><th>#</th><th>Symbol</th><th>Company</th><th class="num">Health</th>${HEALTH_SERIES.map((s) => `<th class="num">${esc(this.catName(s.id))}</th>`).join('')}</tr></thead>
        <tbody>${peers.map((p, i) => `
          <tr class="${p.symbol === sector.symbol ? 'self' : ''}">
            <td>${i + 1}</td><td class="m-name">${esc(p.symbol)}</td><td>${esc(p.name)}</td>${cell(p.health)}
            ${HEALTH_SERIES.map((s) => cell(p.scores[this.catName(s.id)])).join('')}
          </tr>`).join('')}
        </tbody>
      </table>`;
  }

  // ------------------------------------------------------------ calculation docs
  scoringLegend(data, open = true) {
    const fx = this.full?.fx || {};
    const fin = this.full?.financialCurrency;
    const fxLine = fin && fin !== 'USD' && fx[fin]
      ? `<li>Dollar amounts are shown after converting ${esc(fin)} to USD at ${fx[fin]} USD per ${esc(fin)} (live Yahoo FX).</li>` : '';
    const band = (cls, txt) => `<span class="metric-rating ${cls}">${txt}</span>`;
    return `
      <details class="calc-legend" ${open ? 'open' : ''}>
        <summary>How the scores are calculated</summary>
        <ol>
          <li><b>Metric value</b> is computed from Yahoo Finance data: daily prices, the last 4 fiscal years and 5 quarters of statements, and key statistics. Click any metric row for its formula, raw numbers and source links.</li>
          <li><b>Peer group</b>: up to 12 largest companies in the same industry (the sector when the industry has fewer than 5 others).</li>
          <li><b>Fixed rule</b> (label <span class="m-method fixed">fixed rule</span>): straight line between the five thresholds in <code>data/metrics-catalog.json</code>, Poor = 1 … Great = 5; past Great stays 5, below Poor fades to 0. <b>RSI</b> uses a band shape instead: 50–60 = 5, 45–70 = 4, 40–75 = 3, 30–80 = 2, else 1.</li>
          <li><b>Peer bands</b> (label <span class="m-method peer">peer</span>): better than 0–20% of peers = 1 Poor, 20–40% = 2, 40–60% = 3, 60–80% = 4, 80–100% = 5 Great; a tie counts half. Needs at least 5 peers with a value.</li>
          <li><b>Score mode</b>: <b>peer</b> = peer bands, fixed rule with fewer than 5 peers; <b>fixed</b> = fixed rule only; <b>hybrid</b> (<span class="m-method hybrid">hybrid</span>) = the lower of peer and fixed score; <b>info</b> (<span class="m-method info">info</span>) = not scored. <b>Peer-only</b> metrics (volume change, EPS, cash-flow amounts, capex) have no fixed rule: with fewer than 5 peers they are not scored.</li>
          <li><b>Event check</b>: the 1-day and 5-day price moves are not scored; they feed the Event check.</li>
          <li><b>Rating</b>: ${band('great', 'Great ≥ 4.5')} ${band('good', 'Good ≥ 3.5')} ${band('fair', 'Fair ≥ 2.5')} ${band('weak', 'Weak ≥ 1.5')} ${band('poor', 'Poor < 1.5')} ${band('na', 'N/A = no score')}</li>
          <li><b>Category score</b> = average of its scored metrics (missing ones skipped, not 0). <b>Health Score</b> = equal-weight average of the 5 category scores. <b>Grade</b>: A ≥ 4.5 · A- ≥ 4.0 · B+ ≥ 3.5 · B ≥ 3.0 · C+ ≥ 2.5 · C ≥ 2.0 · D ≥ 1.5 · F. <b>Recommendation</b>: Strong Buy ≥ 4.0 · Buy ≥ 3.5 · Hold ≥ 2.5 · Sell ≥ 1.5 · Strong Sell. <b>Growth Score</b> = Growth category, <b>Value Score</b> = Relative Value category.</li>
          <li><a href="glossary.html#scoring">How scores work in full</a> (history rules, backtest groupings, worked example) · <a href="glossary.html">Glossary</a>.</li>
          ${fxLine}
          <li><b>Company panels</b> (Description, Upcoming Events, Recent Events) come from Yahoo Finance: company profile, earnings calendar and analyst estimates, earnings history, 10 years of dividends and splits, and Yahoo news. They are shown for information and are not part of the scores. When Yahoo has no upcoming earnings date, the date is estimated from the legal filing deadline and labelled “Estimated”.</li>
          <li>The recommendation comes from this scoring model only. It is not investment advice; compare it with the analyst consensus shown under the card.</li>
        </ol>
        <div class="calc-links">Check ${esc(data.symbol)} data: ${sourceLinks(data.symbol, ['P', 'IS', 'BS', 'CF', 'KS', 'AN'], this.full?.index?.symbol)
          .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join('')}</div>
      </details>`;
  }

  toggleMetricDetail(row) {
    const next = row.nextElementSibling;
    if (next?.classList.contains('m-detail')) {
      next.remove();
      row.classList.remove('open');
      return;
    }
    const cat = this.currentStockData?.categories.find((c) => c.id === row.dataset.cat);
    const metric = cat?.metrics.find((m) => m.key === row.dataset.key);
    if (!metric) return;
    const tr = document.createElement('tr');
    tr.className = 'm-detail';
    tr.innerHTML = `<td colspan="5">${this.metricDetail(cat.id, metric)}</td>`;
    row.after(tr);
    row.classList.add('open');
  }

  metricDetail(catId, m) {
    const doc = getMetricDoc(m.key);
    const def = this.catalog?.categories.find((c) => c.id === catId)?.metrics.find((d) => d.key === m.key) || {};
    const pts = pointsFor(def);
    const words = ['Poor', 'Weak', 'Fair', 'Good', 'Great'];
    let thresholds = '';
    if (doc.score) {
      thresholds = esc(doc.score);
    } else if (pts) {
      const lowerBetter = pts[4] < pts[0];
      // qualityOfEarnings is marked % in the catalog but its thresholds (0.6 … 1.1) are ratios
      const unit = m.key === 'qualityOfEarnings' ? 'x' : def.unit;
      const fmtTh = (v) => (unit === '$'
        ? (Math.abs(v) >= 1000 ? fmtMoney(v, 'USD') : `$${v}`)
        : `${v}${unit === '%' ? '%' : unit === 'x' ? 'x' : unit === 'days' ? ' days' : ''}`);
      thresholds = words.map((w, i) => `<span class="th th-${w.toLowerCase()}">${w} ${esc(fmtTh(pts[i]))}</span>`).join('') +
        ` <span class="th-dir">${lowerBetter ? 'lower is better' : 'higher is better'}</span>`;
    }
    const inputs = resolveInputs(this.full || {}, doc.inputs);
    const fmtIn = (x) => {
      if (x.value == null) return '<span class="na-val">not reported</span>';
      const a = Math.abs(x.value);
      return esc(a >= 1000 ? fmtMoney(x.value, x.currency) : (Number.isInteger(x.value) ? String(x.value) : x.value.toFixed(4)));
    };
    const links = sourceLinks(this.currentStockData.symbol, doc.src, this.full?.index?.symbol);
    const peerLine = m.key === 'relativePeVsSector' && m.peerPEs
      ? `<div class="calc-line"><span class="calc-k">Peer P/Es</span><span class="calc-inputs">${m.peerPEs.map((p) =>
          `<a class="calc-in" href="https://finance.yahoo.com/quote/${encodeURIComponent(p.symbol)}/key-statistics/" target="_blank" rel="noopener noreferrer">${esc(p.symbol)} ${p.pe > 0 ? p.pe.toFixed(1) : '<span class="na-val">n/a</span>'}</a>`).join('')}
          ${m.median != null ? `<span class="calc-in">median = <b>${m.median.toFixed(2)}</b> (${m.peerCount} peers with positive TTM EPS)</span>` : ''}</span></div>`
      : '';
    return `
      <div class="calc-box">
        <div class="calc-line"><span class="calc-k">What it means</span><span>${esc(doc.about)}</span></div>
        <div class="calc-line"><span class="calc-k">How to read it</span><span>${esc(doc.read)}</span></div>
        <div class="calc-line"><span class="calc-k">Formula</span><span>${esc(doc.f)}</span></div>
        <div class="calc-line"><span class="calc-k">Result</span><span><b>${esc(m.display)}</b> · ${esc(m.period)}${m.score != null ? ` → score <b>${m.score.toFixed(1)}</b> (${esc(m.rating)})` : ''}</span></div>
        ${m.source === 'yahoo-estimate' ? '<div class="calc-line"><span class="calc-k">Source</span><span>Yahoo analyst estimate</span></div>' : ''}
        ${m.source === 'yahoo-fallback' ? '<div class="calc-line"><span class="calc-k">Source</span><span>Yahoo value (no own calculation available)</span></div>' : ''}
        ${m.yahooValue != null ? `<div class="calc-line"><span class="calc-k">Yahoo value</span><span>${esc(m.yahooDisplay ?? m.yahooValue)} <i>(own value above: ${esc(m.display)})</i></span></div>` : ''}
        <div class="calc-line"><span class="calc-k">Score mode</span><span>${esc(m.scoreMode || 'peer')}</span></div>
        <div class="calc-line"><span class="calc-k">Scored by</span><span>${this.methodLine(m, def)}</span></div>
        ${inputs.length ? `<div class="calc-line"><span class="calc-k">Raw inputs</span><span class="calc-inputs">${inputs
          .map((x) => `<span class="calc-in">${esc(x.label)}${x.when ? ` <i>(${esc(x.when)})</i>` : ''} = ${fmtIn(x)}</span>`).join('')}</span></div>` : ''}
        ${peerLine}
        ${thresholds && m.method !== 'info' ? `<div class="calc-line"><span class="calc-k">Fixed-rule thresholds</span><span>${thresholds}</span></div>` : ''}
        <div class="calc-line"><span class="calc-k">Source of the rule</span><span>${esc(def.thresholdSource || 'Dashboard choice, no external source.')} <a href="glossary.html#${esc(m.key)}" target="_blank" rel="noopener">Glossary ↗</a></span></div>
        ${links.length ? `<div class="calc-line"><span class="calc-k">Check data</span><span class="calc-links">${links
          .map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join('')}</span></div>` : ''}
      </div>`;
  }

  methodLine(m, def) {
    const g = this.currentStockData?.peerGroup;
    if (m.method === 'info') return `Not scored, not in the health score. ${esc(def.infoNote || '')}`;
    if (m.method === 'peer' && m.peer) {
      const pct = Math.round(m.peer.share * 100);
      return `Peers: better than ${m.peer.better % 1 ? m.peer.better.toFixed(1) : m.peer.better} of ${m.peer.of} ${esc(g?.type || '')} peers` +
        `${g ? ` (${esc(g.name)})` : ''} = ${pct}% → band ${m.score} (${esc(m.rating)}). ${higherIsBetter(def) ? 'Higher' : 'Lower'} is better.`;
    }
    if (m.method === 'hybrid' && m.peer) {
      const pct = Math.round(m.peer.share * 100);
      const fs = m.peer.fixedScore;
      return `Hybrid: the score is the worse (lower) of the peer-band score and the fixed-rule score. ` +
        `Peer band: better than ${m.peer.better % 1 ? m.peer.better.toFixed(1) : m.peer.better} of ${m.peer.of} ${esc(g?.type || '')} peers` +
        `${g ? ` (${esc(g.name)})` : ''} = ${pct}% → ${m.peer.score}. Fixed rule → ${fs != null ? fs : 'n/a'}. ` +
        `${m.peer.binding === 'fixed' ? 'The fixed score was the binding one (lower).' : 'The peer score was the binding one.'}`;
    }
    if (m.method === 'fixed') {
      const modeNote = m.scoreMode === 'fixed' ? 'Score mode is fixed: never scored against peers. ' : '';
      const why = this.peersPending ? 'peer scores are still loading'
        : g ? `fewer than 5 ${esc(g.type)} peers have a value for this metric` : 'this stock has no peer group';
      return `${modeNote}Fixed rule${m.scoreMode === 'fixed' ? '' : `, because ${why}`}.`;
    }
    if (m.peerOnly && m.value != null) return 'Not scored: fewer than 5 peers have a value (this metric is only scored against peers).';
    return 'Not scored: no value.';
  }

  categoryTables(categories) {
    return categories.map((c) => {
      const rows = c.metrics.map((m) => {
        const cls = ratingClass(m.score);
        const pctWidth = m.score != null ? (m.score / 5) * 100 : 0;
        return `
          <tr class="metric-row ${m.score == null ? 'na' : ''}" data-key="${esc(m.key)}" data-cat="${esc(c.id)}" title="Click to see how this is calculated">
            <td><div class="m-name"><span class="m-toggle">▸</span>${esc(m.name)}<span class="m-mode" data-mode="${esc(m.scoreMode || 'peer')}">mode: ${esc(m.scoreMode || 'peer')}</span></div><div class="m-tip">${esc(m.tooltip)}</div></td>
            <td class="m-value">${esc(m.display)}</td>
            <td class="m-period">${esc(m.period)}</td>
            <td class="m-score">${m.score != null
              ? `<span class="score-bar"><span style="width:${pctWidth}%;background:${scoreColor(m.score)}"></span></span>${m.score.toFixed(1)}`
              : (m.peerOnly && m.value != null ? 'Not scored' : '—')}${m.method ? ` <span class="m-method ${m.method}">${m.method === 'fixed' ? 'fixed rule' : m.method}</span>` : ''}</td>
            <td><span class="metric-rating ${cls}">${esc(m.rating)}</span></td>
          </tr>`;
      }).join('');
      const s = c.categoryScore;
      return `
        <section class="metric-category" data-category="${esc(c.id)}">
          <div class="metric-category-header" style="border-left:4px solid ${c.color || FALLBACK_COLOR}">
            <h3>${esc(c.category)}</h3>
            <span class="metric-rating ${ratingClass(s)}">${s != null ? s.toFixed(1) + ' / 5' : 'N/A'}</span>
            <span class="cat-count">${c.available} of ${c.total} metrics scored</span>
            <div class="cat-desc">${esc(c.description)}</div>
          </div>
          <table class="metrics-table">
            <thead><tr><th>Metric</th><th>Value</th><th class="m-period">Period / basis</th><th>Score</th><th>Rating</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </section>`;
    }).join('');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.dashboard = new StockDashboard();
});
