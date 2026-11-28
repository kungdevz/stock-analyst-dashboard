// Unit tests for validate.js using Node's built-in test runner

import {
  validateJson,
  validateStockData,
  isValidScore,
  isValidPercentile,
  isValidRating,
  isValidUnit,
  isValidMetric,
  isValidCategory,
  ALLOWED_RATINGS,
  ALLOWED_UNITS
} from '../src/validate.js';
import { test } from 'node:test';
import { strictEqual, deepEqual, throws } from 'node:assert';

// Test isValidScore
test('isValidScore - valid scores', () => {
  strictEqual(isValidScore(0), true);
  strictEqual(isValidScore(1), true);
  strictEqual(isValidScore(3), true);
  strictEqual(isValidScore(5), true);
});

test('isValidScore - null score', () => {
  strictEqual(isValidScore(null), true);
});

test('isValidScore - invalid scores', () => {
  strictEqual(isValidScore(-1), false);
  strictEqual(isValidScore(6), false);
  strictEqual(isValidScore(3.5), false);
  strictEqual(isValidScore('3'), false);
  strictEqual(isValidScore(true), false);
  strictEqual(isValidScore({}), false);
});

// Test isValidPercentile
test('isValidPercentile - valid percentiles', () => {
  strictEqual(isValidPercentile(0), true);
  strictEqual(isValidPercentile(25), true);
  strictEqual(isValidPercentile(50), true);
  strictEqual(isValidPercentile(100), true);
});

test('isValidPercentile - null percentile', () => {
  strictEqual(isValidPercentile(null), true);
});

test('isValidPercentile - invalid percentiles', () => {
  strictEqual(isValidPercentile(-1), false);
  strictEqual(isValidPercentile(101), false);
  strictEqual(isValidPercentile(50.5), false);
  strictEqual(isValidPercentile('50'), false);
  strictEqual(isValidPercentile(true), false);
});

// Test isValidRating
test('isValidRating - valid ratings', () => {
  ALLOWED_RATINGS.forEach(rating => {
    strictEqual(isValidRating(rating), true);
  });
});

test('isValidRating - invalid ratings', () => {
  strictEqual(isValidRating('Poor '),', false);
  strictEqual(isValidRating('poor'), false);
  strictEqual(isValidRating('Excellent'), false);
  strictEqual(isValidRating(''), false);
  strictEqual(isValidRating(3), false);
});

// Test isValidUnit
test('isValidUnit - valid units', () => {
  ALLOWED_UNITS.forEach(unit => {
    strictEqual(isValidUnit(unit), true);
  });
});

test('isValidUnit - invalid units', () => {
  strictEqual(isValidUnit('% '), false);
  strictEqual(isValidUnit('px'), false);
  strictEqual(isValidUnit('currency'), false);
  strictEqual(isValidUnit(3), false);
});

// Test isValidMetric
test('isValidMetric - valid metric', () => {
  const metric = {
    score: 4,
    percentile: 75,
    rating: 'Good',
    unit: '%',
    value: 2.5
  };
  strictEqual(isValidMetric(metric), true);
});

test('isValidMetric - metric with null values', () => {
  const metric = {
    score: null,
    percentile: null,
    value: 2.5
  };
  strictEqual(isValidMetric(metric), true);
});

test('isValidMetric - invalid metric', () => {
  const invalidMetrics = [
    { score: 6, percentile: 50 },           // score out of range
    { score: 3, percentile: 150 },          // percentile out of range
    { score: 3, percentile: 50, rating: 'Great!' }, // invalid rating
    { score: 3, percentile: 50, unit: '%' }, // valid
    { score: '3', percentile: 50 },         // score not integer
    { score: 3, percentile: '50' },         // percentile not integer
  ];
  
  strictEqual(isValidMetric(invalidMetrics[0]), false);
  strictEqual(isValidMetric(invalidMetrics[1]), false);
  strictEqual(isValidMetric(invalidMetrics[3]), true);
});

// Test isValidCategory
test('isValidCategory - valid category', () => {
  const category = {
    categoryScore: 4,
    metrics: [
      {
        score: 3,
        percentile: 60,
        rating: 'Fair',
        unit: '%'
      }
    ]
  };
  strictEqual(isValidCategory(category), true);
});

test('isValidCategory - category with empty metrics', () => {
  const category = {
    categoryScore: 3,
    metrics: []
  };
  strictEqual(isValidCategory(category), true);
});

test('isValidCategory - invalid category', () => {
  const invalidCategories = [
    { categoryScore: 6, metrics: [] },                    // categoryScore out of range
    { categoryScore: 3, metrics: [{ score: 10 }] },       // metric score out of range
    { categoryScore: 3, metrics: [{ invalid: true }] }    // invalid metric
  ];
  
  strictEqual(isValidCategory(invalidCategories[0]), false);
  strictEqual(isValidCategory(invalidCategories[1]), false);
  strictEqual(isValidCategory(invalidCategories[2]), false);
});

// Test validateStockData
test('validateStockData - valid stock data', () => {
  const data = {
    symbol: 'TSLA',
    price: {
      current: 250.75,
      marketCap: 785000000000
    },
    categories: {
      priceMomentum: {
        categoryScore: 4,
        metrics: []
      },
      profitability: {
        categoryScore: 3,
        metrics: [
          {
            score: 3,
            percentile: 60,
            rating: 'Fair',
            unit: '%'
          }
        ]
      }
    }
  };
  
  const result = validateStockData(data);
  strictEqual(result.valid, true);
  deepEqual(result.errors, []);
});

test('validateStockData - invalid stock data', () => {
  const invalidData = {
    symbol: 'TSLA',
    categories: {
      priceMomentum: {
        categoryScore: 7, // invalid score
        metrics: []
      }
    }
  };
  
  const result = validateStockData(invalidData);
  strictEqual(result.valid, false);
});

test('validateStockData - missing symbol', () => {
  const data = {
    categories: {}
  };
  
  const result = validateStockData(data);
  strictEqual(result.valid, false);
  strictEqual(result.errors.includes('Missing symbol'), true);
});

// Test validateJson
test('validateJson - validates the same as validateStockData', () => {
  const data = {
    symbol: 'AAPL',
    categories: {}
  };
  
  const result1 = validateJson(data);
  const result2 = validateStockData(data);
  
  strictEqual(result1.valid, result2.valid);
  deepEqual(result1.errors, result2.errors);
});