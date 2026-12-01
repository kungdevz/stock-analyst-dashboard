// Rebalance_Trigger: builds Decision_Dates from a rule, never from calendar dates the user types.
//
// `tradingDates` is a sorted array of ISO dates (YYYY-MM-DD) on which the market traded.
// Periodic triggers step N trading days or N months from the first usable date. Signal-driven
// triggers make every trading day a candidate; the rules then filter them, and createSignalGuard
// enforces the minimum holding period and the per-symbol cooldown.
'use strict';

// ISO date plus n months (UTC), clamping the day to the end of a shorter month.
function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const total = (m - 1) + n;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

// First index in sorted `dates` with dates[i] >= target, or -1.
function firstIndexOnOrAfter(dates, target) {
  let lo = 0, hi = dates.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (dates[mid] < target) lo = mid + 1; else hi = mid; }
  return lo < dates.length ? lo : -1;
}

// Periodic stepping: { unit: 'days'|'months', every: N } from dates[startIndex].
function stepDates(dates, { unit, every }, startIndex = 0) {
  const out = [];
  if (!Array.isArray(dates) || startIndex < 0 || startIndex >= dates.length || !(every >= 1)) return out;
  if (unit === 'days') {
    for (let i = startIndex; i < dates.length; i += every) out.push(dates[i]);
    return out;
  }
  const first = dates[startIndex];
  for (let k = 0; ; k++) {
    const idx = firstIndexOnOrAfter(dates, addMonths(first, every * k));
    if (idx < 0) break;
    if (!out.length || dates[idx] > out[out.length - 1]) out.push(dates[idx]);
    else if (addMonths(first, every * k) > dates[dates.length - 1]) break;
  }
  return out;
}

// Decision_Dates for a trigger: { type: 'periodic', unit, every } or { type: 'signal' }.
function decisionDates(tradingDates, trigger, { firstUsableIndex = 0 } = {}) {
  if (!trigger || trigger.type === 'periodic') return stepDates(tradingDates, trigger || { unit: 'months', every: 3 }, firstUsableIndex);
  if (trigger.type === 'signal') return tradingDates.slice(Math.max(0, firstUsableIndex));
  return [];
}

// Guards for signal-driven triggers, counted in trading-day indexes.
//   a held symbol cannot be sold within minHoldingDays of its purchase;
//   a symbol cannot be bought again within cooldownDays of its last sale.
function createSignalGuard({ minHoldingDays = 21, cooldownDays = 21 } = {}) {
  const boughtAt = new Map();
  const soldAt = new Map();
  return {
    canSell(symbol, idx) { return !boughtAt.has(symbol) || idx - boughtAt.get(symbol) >= minHoldingDays; },
    canBuy(symbol, idx) { return !soldAt.has(symbol) || idx - soldAt.get(symbol) >= cooldownDays; },
    recordBuy(symbol, idx) { boughtAt.set(symbol, idx); },
    recordSell(symbol, idx) { soldAt.set(symbol, idx); boughtAt.delete(symbol); }
  };
}

module.exports = { addMonths, firstIndexOnOrAfter, stepDates, decisionDates, createSignalGuard };
