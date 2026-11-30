// Builds the Overview panels (Description, Upcoming Events, Recent Events) from
// the raw /api/stock/:symbol/events response. Pure functions, no DOM.
// All text is returned as plain strings; the page escapes it before display.

const DAY = 86400;
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : null);
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const toUnix = (d) => Math.floor(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 1000);

// Last day of the month `months` after the month of `dateStr` (YYYY-MM-DD)
function monthEndAfter(dateStr, months) {
  const y = +dateStr.slice(0, 4), m = +dateStr.slice(5, 7) - 1;
  return iso(Date.UTC(y, m + months + 1, 0) / 1000);
}
const quarterLabel = (dateStr) => `Q${Math.floor((+dateStr.slice(5, 7) - 1) / 3) + 1} ${dateStr.slice(0, 4)}`;

export const isThai = (symbol) => /\.BK$/i.test(symbol || '');

// ---------------------------------------------------------------- Description

export function buildProfile(ev) {
  const p = ev?.profile || {};
  const sym = ev?.symbol || '';
  const thai = isThai(sym);
  const base = sym.replace(/\.BK$/i, '');
  const links = [
    { label: 'Yahoo profile', url: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/profile/` },
    ...(thai ? [{ label: 'SET company profile', url: `https://www.set.or.th/en/market/product/stock/quote/${encodeURIComponent(base)}/company-profile/information` }] : [])
  ];
  return {
    name: ev?.name || sym,
    description: typeof p.description === 'string' && p.description.trim() ? p.description.trim() : null,
    sector: p.sector || null,
    industry: p.industry || null,
    website: httpsOnly(p.website) || (typeof p.website === 'string' && /^http:\/\//i.test(p.website) ? httpsOnly(p.website.replace(/^http:/i, 'https:')) : null),
    employees: isNum(p.employees) ? p.employees : null,
    location: [p.city, p.country].filter(Boolean).join(', ') || null,
    links
  };
}

// ---------------------------------------------------------------- Upcoming Events

// Legal filing deadlines used when Yahoo has no upcoming earnings date
const DEADLINES = {
  th: { quarter: 45, year: 60, text: 'SET-listed companies must publish quarterly results within 45 days of quarter end and annual results within 60 days of fiscal year end' },
  us: { quarter: 45, year: 60, text: 'US companies file quarterly results (10-Q) within 40–45 days of quarter end and annual results (10-K) within 60–90 days of fiscal year end; the earliest deadlines (45 / 60 days) are used' }
};

export function estimateEarningsDate(ev, now) {
  const qEnds = (ev?.quarterEnds || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  if (!qEnds.length) return null;
  const fyEnds = (ev?.fiscalYearEnds || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const fyMonth = fyEnds.length ? fyEnds[fyEnds.length - 1].slice(5, 7) : '12';
  const rule = DEADLINES[isThai(ev.symbol) ? 'th' : 'us'];
  // next quarter after the latest reported one; roll forward if that deadline has already passed
  let qEnd = monthEndAfter(qEnds[qEnds.length - 1], 3);
  for (let i = 0; i < 8; i++) {
    const yearEnd = qEnd.slice(5, 7) === fyMonth;
    const lag = yearEnd ? rule.year : rule.quarter;
    const date = toUnix(qEnd) + lag * DAY;
    if (date >= now - DAY) {
      return {
        date, status: 'estimated', forQuarterEnd: qEnd, isYearEnd: yearEnd,
        rule: `Estimated from the filing deadline: ${rule.text}. The next period ends ${qEnd}` +
          `${yearEnd ? ' (fiscal year end)' : ''}, so results are due by about ${iso(date)} (${lag} days later).`
      };
    }
    qEnd = monthEndAfter(qEnd, 3);
  }
  return null;
}

export function buildUpcoming(ev, now = Math.floor(Date.now() / 1000)) {
  const cal = ev?.calendar || null;
  const cur = ev?.financialCurrency || ev?.priceCurrency || '';
  const dates = (cal?.earningsDates || []).filter(isNum).sort((a, b) => a - b);
  const future = dates.filter((d) => d >= now - DAY);

  let earnings;
  if (future.length) {
    const est = estimateEarningsDate(ev, now);
    earnings = {
      date: future[0],
      dateEnd: future.length > 1 && future[future.length - 1] - future[0] >= DAY ? future[future.length - 1] : null,
      status: cal.earningsDateIsEstimate === false ? 'confirmed' : 'yahoo-estimate',
      forQuarterEnd: est?.forQuarterEnd || null,
      rule: cal.earningsDateIsEstimate === false
        ? 'Date confirmed by the company (Yahoo Finance calendar).'
        : 'Yahoo Finance estimate based on the company’s past reporting dates; not yet confirmed by the company.'
    };
  } else {
    earnings = estimateEarningsDate(ev, now);
  }
  if (earnings) {
    earnings.daysAway = Math.max(0, Math.ceil((earnings.date - now) / DAY));
    earnings.eps = isNum(cal?.epsAverage) ? { avg: cal.epsAverage, low: cal.epsLow, high: cal.epsHigh, currency: cur } : null;
    earnings.revenue = isNum(cal?.revenueAverage) ? { avg: cal.revenueAverage, low: cal.revenueLow, high: cal.revenueHigh, currency: cur } : null;
  }

  const dividends = [];
  if (isNum(cal?.exDividendDate) && cal.exDividendDate >= now - DAY) {
    dividends.push({ type: 'exDividend', date: cal.exDividendDate, daysAway: Math.max(0, Math.ceil((cal.exDividendDate - now) / DAY)) });
  }
  if (isNum(cal?.dividendDate) && cal.dividendDate >= now - DAY) {
    dividends.push({ type: 'payment', date: cal.dividendDate, daysAway: Math.max(0, Math.ceil((cal.dividendDate - now) / DAY)) });
  }
  const past = (ev?.dividends || []).filter((d) => isNum(d.date) && d.date < now).sort((a, b) => b.date - a.date);
  const lastDividend = past.length ? { date: past[0].date, amount: past[0].amount, currency: ev?.priceCurrency || '' } : null;

  const sym = ev?.symbol || '';
  const base = sym.replace(/\.BK$/i, '');
  const links = [
    { label: 'Yahoo analyst estimates', url: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/analysis/` },
    ...(isThai(sym)
      ? [{ label: 'SET company news', url: `https://www.set.or.th/en/market/product/stock/quote/${encodeURIComponent(base)}/news` }]
      : [{ label: 'SEC filings', url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(sym)}&type=10-Q` }])
  ];
  return { earnings, dividends, lastDividend, calendarAvailable: cal != null, links };
}

// ---------------------------------------------------------------- Recent Events

export function buildRecent(ev, now = Math.floor(Date.now() / 1000), { dividendDays = 365 } = {}) {
  const items = [];
  const cur = ev?.financialCurrency || ev?.priceCurrency || '';

  const hist = (ev?.calendar?.earningsHistory || []).filter((h) => isNum(h.quarterEnd)).sort((a, b) => b.quarterEnd - a.quarterEnd).slice(0, 4);
  for (const h of hist) {
    const q = iso(h.quarterEnd);
    const surprise = isNum(h.epsActual) && isNum(h.epsEstimate) && h.epsEstimate !== 0
      ? ((h.epsActual - h.epsEstimate) / Math.abs(h.epsEstimate)) * 100 : null;
    items.push({
      type: 'earnings', date: h.quarterEnd, dateLabel: `Quarter ended ${q}`,
      title: `${quarterLabel(q)} results`,
      epsActual: isNum(h.epsActual) ? h.epsActual : null,
      epsEstimate: isNum(h.epsEstimate) ? h.epsEstimate : null,
      surprise, beat: surprise == null ? null : surprise >= 0, currency: cur
    });
  }

  for (const d of ev?.dividends || []) {
    if (isNum(d.date) && d.date <= now && now - d.date <= dividendDays * DAY && isNum(d.amount)) {
      items.push({ type: 'dividend', date: d.date, dateLabel: `Ex-date ${iso(d.date)}`, title: 'Dividend', amount: d.amount, currency: ev?.priceCurrency || '' });
    }
  }

  // splits are rare, so all splits in the 10-year history are listed
  for (const s of ev?.splits || []) {
    if (!isNum(s.date)) continue;
    const ratio = isNum(s.numerator) && isNum(s.denominator) ? `${s.numerator}-for-${s.denominator}` : String(s.ratio || '');
    items.push({ type: 'split', date: s.date, dateLabel: iso(s.date), title: `Stock split ${ratio}`, ratio });
  }

  for (const n of ev?.news?.items || []) {
    const link = httpsOnly(n.link);
    if (!link || typeof n.title !== 'string' || !n.title.trim() || !isNum(n.time)) continue;
    items.push({ type: 'news', date: n.time, dateLabel: iso(n.time), title: n.title.trim(), publisher: typeof n.publisher === 'string' ? n.publisher : '', link });
  }

  items.sort((a, b) => b.date - a.date);
  return {
    items,
    counts: { earnings: hist.length, dividend: items.filter((i) => i.type === 'dividend').length, split: items.filter((i) => i.type === 'split').length, news: items.filter((i) => i.type === 'news').length },
    newsQuery: ev?.news?.query || null,
    newsAvailable: ev?.news != null,
    earningsAvailable: ev?.calendar != null,
    dividendsAvailable: ev?.dividends != null
  };
}
