// Unit tests for format.js using Node's built-in test runner

import {
  formatPercent,
  formatMultiple,
  formatRatio,
  formatAmount,
  formatCompactPercent,
  formatValue,
  formatMetric,
  FORMATS,
  SCALES
} from '../src/format.js';
import { test } from 'node:test';
import { strictEqual, deepEqual } from 'node:assert';

// Test formatPercent
test('formatPercent - basic formatting', () => {
  strictEqual(formatPercent(0.255), '25.5%');
  strictEqual(formatPercent(0.012), '1.2%');
  strictEqual(formatPercent(1), '100.0%');
  strictEqual(formatPercent(0), '0.0%');
});

test('formatPercent - with decimals option', () => {
  strictEqual(formatPercent(0.1234, { decimals: 2 }), '12.34%');
  strictEqual(formatPercent(0.1234, { decimals: 0 }), '12%');
  strictEqual(formatPercent(0.001, { decimals: 3 }), '0.100%');
});

// Test formatMultiple
test('formatMultiple - basic formatting', () => {
  strictEqual(formatMultiple(1.5), '1.50x');
  strictEqual(formatMultiple(2.345), '2.35x');
  strictEqual(formatMultiple(10), '10.00x');
});

test('formatMultiple - with decimals option', () => {
  strictEqual(formatMultiple(1.5, { decimals: 1 }), '1.5x');
  strictEqual(formatMultiple(1.5, { decimals: 3 }), '1.500x');
});

// Test formatRatio
test('formatRatio - basic formatting', () => {
  strictEqual(formatRatio(1.5), '1.50');
  strictEqual(formatRatio(2.345), '2.35');
  strictEqual(formatRatio(0.5), '0.50');
});

test('formatRatio - with decimals option', () => {
  strictEqual(formatRatio(1.5, { decimals: 1 }), '1.5');
  strictEqual(formatRatio(1.5, { decimals: 3 }), '1.500');
});

// Test formatAmount
test('formatAmount - small amounts', () => {
  strictEqual(formatAmount(100), '$100.00');
  strictEqual(formatAmount(1000), '$1.00K');
  strictEqual(formatAmount(10000), '$10.00K');
});

test('formatAmount - amounts in thousands', () => {
  strictEqual(formatAmount(1500), '$1.50K');
  strictEqual(formatAmount(12345), '$12.35K');
});

test('formatAmount - amounts in millions', () => {
  strictEqual(formatAmount(1000000), '$1.00M');
  strictEqual(formatAmount(1500000), '$1.50M');
  strictEqual(formatAmount(12345678), '$12.35M');
});

test('formatAmount - amounts in billions', () => {
  strictEqual(formatAmount(1000000000), '$1.00B');
  strictEqual(formatAmount(1500000000), '$1.50B');
  strictEqual(formatAmount(12345678901), '$12.35B');
});

test('formatAmount - with currency option', () => {
  strictEqual(formatAmount(1000, { currency: '€' }), '€1.00K');
  strictEqual(formatAmount(1000000, { currency: '£' }), '£1.00M');
});

test('formatAmount - negative amounts', () => {
  strictEqual(formatAmount(-1000), '-$1.00K');
  strictEqual(formatAmount(-1000000), '-$1.00M');
  strictEqual(formatAmount(-1000000000), '-$1.00B');
});

test('formatAmount - with decimals option', () => {
  strictEqual(formatAmount(1500, { decimals: 1 }), '$1.5K');
  strictEqual(formatAmount(1500, { decimals: 3 }), '$1.500K');
});

// Test formatCompactPercent
test('formatCompactPercent - basic formatting', () => {
  strictEqual(formatCompactPercent(0.01), '1.00%');  // 1%
  strictEqual(formatCompactPercent(0.1), '10.00%');  // 10%
  strictEqual(formatCompactPercent(1), '100.00%');   // 100%
});

test('formatCompactPercent - compact with K suffix', () => {
  strictEqual(formatCompactPercent(10), '1,000.00%');  // 1000%
  strictEqual(formatCompactPercent(10.6), '1,060.00%'); // 1060%
});

test('formatCompactPercent - with suffix option', () => {
  strictEqual(formatCompactPercent(0.01, { suffix: ' pct' }), '1.00 pct');
});

test('formatCompactPercent - negative values', () => {
  strictEqual(formatCompactPercent(-0.01), '-1.00%');
  strictEqual(formatCompactPercent(-10), '-1,000.00%');
});

// Test formatValue
test('formatValue - all format types', () => {
  strictEqual(formatValue(0.25, FORMATS.PERCENT), '25.0%');
  strictEqual(formatValue(1.5, FORMATS.MULTIPLE), '1.50x');
  strictEqual(formatValue(2.5, FORMATS.RATIO), '2.50');
  strictEqual(formatValue(1000, FORMATS.AMOUNT), '$1.00K');
  strictEqual(formatValue(0.01, FORMATS.COMPACT_PERCENT), '1.00%');
});

test('formatValue - invalid type', () => {
  strictEqual(formatValue(123, 'invalid'), '123');
});

// Test formatMetric
test('formatMetric - percentage unit', () => {
  strictEqual(formatMetric(0.255, '%'), '25.5%');
  strictEqual(formatMetric(0.012, '%'), '1.2%');
});

test('formatMetric - multiple unit', () => {
  strictEqual(formatMetric(1.5, 'x'), '1.50x');
  strictEqual(formatMetric(2.345, 'x'), '2.35x');
});

test('formatMetric - ratio unit', () => {
  strictEqual(formatMetric(1.5, 'ratio'), '1.50');
  strictEqual(formatMetric(0.5, 'ratio'), '0.50');
});

test('formatMetric - amount unit', () => {
  strictEqual(formatMetric(1.5, '$'), '$1.50');
  strictEqual(formatMetric(1000, '$'), '$1.00K');
  strictEqual(formatMetric(1000000, '$'), '$1.00M');
});

test('formatMetric - million unit', () => {
  strictEqual(formatMetric(1.5, 'million'), '$1,500,000.00');
  strictEqual(formatMetric(1, 'million'), '$1,000,000.00');
});

test('formatMetric - billion unit', () => {
  strictEqual(formatMetric(1.5, 'billion'), '$1,500,000,000.00');
  strictEqual(formatMetric(1, 'billion'), '$1,000,000,000.00');
});

test('formatMetric - thousand unit', () => {
  strictEqual(formatMetric(1.5, 'thousand'), '$1,500.00');
  strictEqual(formatMetric(1, 'thousand'), '$1,000.00');
});

test('formatMetric - invalid unit', () => {
  strictEqual(formatMetric(123, 'invalid'), '123');
});

// Integration tests
test('formatAmount - real world examples', () => {
  // Market cap examples
  strictEqual(formatAmount(785000000000), '$785.00B');
  strictEqual(formatAmount(1250000000), '$1.25B');
  strictEqual(formatAmount(45500000), '$45.50M');
  strictEqual(formatAmount(12300), '$12.30K');
});

test('formatCompactPercent - compact percentage examples', () => {
  strictEqual(formatCompactPercent(0.0106), '1.06%');
  strictEqual(formatCompactPercent(1.06), '106.00%');
});