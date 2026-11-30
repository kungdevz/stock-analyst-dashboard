// Tests for src/events.js using saved /events fixtures (no network).
import fs from 'node:fs';
import { buildProfile, buildUpcoming, buildRecent, estimateEarningsDate } from '../src/events.js';

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const load = (s) => JSON.parse(fs.readFileSync(new URL(`./fixtures/events-${s}.json`, import.meta.url), 'utf8'));
const iso = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '-');

for (const s of ['AH_BK', 'KBANK_BK', 'PTT_BK', 'TSLA', 'AAPL']) {
  const ev = load(s);
  const now = ev.savedAt;
  const p = buildProfile(ev), u = buildUpcoming(ev, now), r = buildRecent(ev, now);
  console.log(`\n=== ${ev.symbol}: ${p.sector} / ${p.industry} | ${p.website} | employees ${p.employees ?? 'Not reported'}`);
  const e = u.earnings;
  console.log(`  Upcoming earnings: ${e ? `${iso(e.date)}${e.dateEnd ? ' – ' + iso(e.dateEnd) : ''} [${e.status}] in ${e.daysAway} days, EPS est ${e.eps?.avg ?? '-'}, revenue est ${e.revenue?.avg ?? '-'}` : 'none'}`);
  if (e?.status === 'estimated') console.log(`    rule: ${e.rule}`);
  console.log(`  Upcoming dividends: ${u.dividends.map((d) => `${d.type} ${iso(d.date)}`).join(', ') || 'none'} | last dividend ${u.lastDividend ? `${iso(u.lastDividend.date)} ${u.lastDividend.amount}` : '-'}`);
  console.log(`  Recent (${r.items.length}):`, JSON.stringify(r.counts));
  for (const i of r.items.slice(0, 8)) {
    console.log(`    ${iso(i.date)} ${i.type.padEnd(8)} ${i.title.slice(0, 60)}${i.type === 'earnings' ? ` EPS ${i.epsActual} vs ${i.epsEstimate} (${i.surprise?.toFixed(1)}%)` : ''}${i.type === 'dividend' ? ` ${i.amount} ${i.currency}` : ''}`);
  }

  // profile
  ok(p.description && p.description.length > 100, `${s} description`);
  ok(p.website == null || p.website.startsWith('https://'), `${s} website https`);
  ok(p.links.every((l) => l.url.startsWith('https://')), `${s} profile links https`);
  // upcoming: always an earnings date (Yahoo or estimated), in the future
  ok(e && e.date >= now - 86400, `${s} upcoming earnings in future`);
  ok(u.dividends.every((d) => d.date >= now - 86400), `${s} dividends future only`);
  // the "estimated" badge only when Yahoo has no future date
  const yahooFuture = (ev.calendar?.earningsDates || []).some((d) => d >= now - 86400);
  ok((e.status === 'estimated') === !yahooFuture, `${s} estimated only without Yahoo date`);
  // recent: sorted, surprise % matches Yahoo's
  ok(r.items.every((x, i, a) => i === 0 || a[i - 1].date >= x.date), `${s} recent sorted newest first`);
  for (const i of r.items.filter((x) => x.type === 'earnings')) {
    const h = ev.calendar.earningsHistory.find((x) => x.quarterEnd === i.date);
    if (h.surprisePercent != null && i.surprise != null) ok(Math.abs(i.surprise - h.surprisePercent * 100) < 0.5, `${s} surprise ${i.surprise} vs Yahoo ${h.surprisePercent * 100}`);
  }
  ok(r.items.filter((x) => x.type === 'news').every((x) => x.link.startsWith('https://')), `${s} news https`);
  ok(!JSON.stringify(r.items).match(/NaN|undefined/), `${s} no NaN/undefined`);
}

// AH: no Yahoo date -> estimate from SET deadline. Last quarter 2026-09-30 -> next 2026-12-31 = FY end -> +60 days
{
  const ev = load('AH_BK');
  const est = estimateEarningsDate(ev, ev.savedAt);
  ok(est && est.forQuarterEnd === '2026-12-31' && est.isYearEnd && iso(est.date) === '2027-03-01', `AH estimate ${est && iso(est.date)}`);
  ok(/45 days/.test(est.rule) && /60 days/.test(est.rule), 'AH rule text mentions SET deadlines');
}
// US quarter (not FY end): AAPL FY ends Sep; last quarter 2026-09-30 -> next 2026-12-31 -> +45 days
{
  const ev = load('AAPL');
  const est = estimateEarningsDate(ev, ev.savedAt);
  ok(est && est.forQuarterEnd === '2026-12-31' && !est.isYearEnd && iso(est.date) === '2027-02-14', `AAPL estimate ${est && iso(est.date)}`);
}
// Stale data rolls forward to the next deadline still ahead
{
  const ev = { symbol: 'X.BK', quarterEnds: ['2025-03-31'], fiscalYearEnds: ['2024-12-31'] };
  const now = Date.UTC(2026, 0, 10) / 1000;
  const est = estimateEarningsDate(ev, now);
  ok(est && est.date >= now && est.forQuarterEnd === '2025-12-31', `roll-forward ${est && est.forQuarterEnd}`);
}
// Past Yahoo earnings date is ignored -> estimate used
{
  const ev = { ...load('TSLA') };
  ev.calendar = { ...ev.calendar, earningsDates: [ev.savedAt - 30 * 86400] };
  ok(buildUpcoming(ev, ev.savedAt).earnings.status === 'estimated', 'past Yahoo date replaced by estimate');
}
// Empty / missing modules never crash
{
  const empty = { symbol: 'EMPTY.BK', profile: {}, calendar: null, dividends: null, splits: null, news: null, quarterEnds: [], fiscalYearEnds: [] };
  const p = buildProfile(empty), u = buildUpcoming(empty), r = buildRecent(empty);
  ok(p.description === null && p.employees === null, 'empty profile -> nulls');
  ok(u.earnings === null && u.dividends.length === 0 && !u.calendarAvailable, 'empty upcoming');
  ok(r.items.length === 0 && !r.newsAvailable, 'empty recent');
  ok(buildProfile(undefined).links.length >= 1 && buildRecent(undefined).items.length === 0, 'undefined input');
}
// Unsafe links and fields are dropped
{
  const ev = {
    symbol: 'T', profile: { website: 'javascript:alert(1)' },
    news: { items: [
      { title: 'ok', link: 'https://example.com/a', time: 1, publisher: 'P' },
      { title: 'bad', link: 'http://example.com/b', time: 2 },
      { title: 'js', link: 'javascript:alert(1)', time: 3 },
      { title: '<img src=x onerror=alert(1)>', link: 'https://example.com/"onmouseover', time: 4 }
    ] }
  };
  const r = buildRecent(ev, 10);
  ok(r.items.length === 1 && r.items[0].title === 'ok', `unsafe news links dropped (${r.items.length})`);
  ok(buildProfile(ev).website === null, 'javascript: website dropped');
  ok(buildProfile({ symbol: 'T', profile: { website: 'http://foo.com' } }).website === 'https://foo.com', 'http website upgraded to https');
}

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
