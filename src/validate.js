// Validation utilities for stock analyst dashboard

const ALLOWED_RATINGS = ['Poor', 'Weak', 'Fair', 'Good', 'Great'];
const ALLOWED_UNITS = ['%', 'x', 'ratio', '$', 'million', 'billion', 'thousand'];
const VALID_CATEGORIES = ['priceMomentum', 'profitability', 'cashFlow', 'growth', 'relativeValue', 'value', 'momentum', 'quality', 'volume'];

/**
 * Validates a score value
 * @param {number|null} score - The score to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidScore(score) {
  if (score === null) return true;
  if (typeof score !== 'number') return false;
  if (!Number.isInteger(score)) return false;
  return score >= 0 && score <= 5;
}

/**
 * Validates a percentile value
 * @param {number|null} percentile - The percentile to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidPercentile(percentile) {
  if (percentile === null) return true;
  if (typeof percentile !== 'number') return false;
  if (!Number.isInteger(percentile)) return false;
  return percentile >= 0 && percentile <= 100;
}

/**
 * Validates a rating value
 * @param {string} rating - The rating to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidRating(rating) {
  return ALLOWED_RATINGS.includes(rating);
}

/**
 * Validates a unit value
 * @param {string} unit - The unit to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidUnit(unit) {
  return ALLOWED_UNITS.includes(unit);
}

/**
 * Validates a metric object
 * @param {object} metric - The metric to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidMetric(metric) {
  if (!metric || typeof metric !== 'object') return false;
  
  // score and percentile can be null or valid integers
  if (!isValidScore(metric.score)) return false;
  if (!isValidPercentile(metric.percentile)) return false;
  
  // rating must be valid if present
  if (metric.rating !== undefined && !isValidRating(metric.rating)) return false;
  
  // unit must be valid if present
  if (metric.unit !== undefined && !isValidUnit(metric.unit)) return false;
  
  return true;
}

/**
 * Validates a category object
 * @param {object} category - The category to validate
 * @returns {boolean} - True if valid, false otherwise
 */
function isValidCategory(category) {
  if (!category || typeof category !== 'object') return false;
  
  // metrics can be empty array or valid metric objects
  if (!Array.isArray(category.metrics)) return false;
  for (const metric of category.metrics) {
    if (!isValidMetric(metric)) return false;
  }
  
  // categoryScore must be valid if present
  if (category.categoryScore !== undefined && !isValidScore(category.categoryScore)) return false;
  
  return true;
}

/**
 * Validates the overall stock data structure
 * @param {object} data - The data to validate
 * @returns {object} - { valid: boolean, errors: string[] }
 */
function validateStockData(data) {
  const errors = [];
  
  if (!data || typeof data !== 'object') {
    return { valid: false, errors: ['Data must be an object'] };
  }
  
  // Validate stock identifier
  if (!data.symbol) {
    errors.push('Missing symbol');
  }
  
  // Validate price data if present
  if (data.price) {
    if (typeof data.price !== 'object') {
      errors.push('Price must be an object');
    }
  }
  
  // Validate categories if present
  if (data.categories) {
    if (typeof data.categories !== 'object') {
      errors.push('Categories must be an object');
    } else {
      for (const [categoryName, categoryData] of Object.entries(data.categories)) {
        if (!isValidCategory(categoryData)) {
          errors.push(`Invalid category: ${categoryName}`);
        }
      }
    }
  }
  
  return { valid: errors.length === 0, errors };
}

/**
 * Validates a JSON file content
 * @param {object} jsonData - The parsed JSON content
 * @returns {object} - { valid: boolean, errors: string[] }
 */
function validateJson(jsonData) {
  return validateStockData(jsonData);
}

export {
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
};