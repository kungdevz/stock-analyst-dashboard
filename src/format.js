// Formatting utilities for stock analyst dashboard

const FORMATS = {
  PERCENT: 'percent',
  MULTIPLE: 'multiple',
  RATIO: 'ratio',
  AMOUNT: 'amount',
  COMPACT_PERCENT: 'compactPercent'
};

const SCALES = {
  thousand: 1_000,
  million: 1_000_000,
  billion: 1_000_000_000
};

/**
 * Formats a number as a percentage
 * @param {number} value - The value to format
 * @param {object} options - Formatting options
 * @returns {string} - Formatted percentage string
 */
function formatPercent(value, options = {}) {
  const { decimals = 1 } = options;
  return `${(value * 100).toFixed(decimals)}%`;
}

/**
 * Formats a number as a multiple
 * @param {number} value - The value to format
 * @param {object} options - Formatting options
 * @returns {string} - Formatted multiple string
 */
function formatMultiple(value, options = {}) {
  const { decimals = 2 } = options;
  return `${value.toFixed(decimals)}x`;
}

/**
 * Formats a number as a ratio
 * @param {number} value - The value to format
 * @param {object} options - Formatting options
 * @returns {string} - Formatted ratio string
 */
function formatRatio(value, options = {}) {
  const { decimals = 2 } = options;
  return `${value.toFixed(decimals)}`;
}

/**
 * Formats a number as an amount with currency symbol and compact suffixes
 * @param {number} value - The value to format
 * @param {object} options - Formatting options
 * @returns {string} - Formatted amount string
 */
function formatAmount(value, options = {}) {
  const { decimals = 2, currency = '$' } = options;
  
  const absValue = Math.abs(value);
  let suffix = '';
  let scaledValue = absValue;
  
  if (absValue >= SCALES.billion) {
    suffix = 'B';
    scaledValue = absValue / SCALES.billion;
  } else if (absValue >= SCALES.million) {
    suffix = 'M';
    scaledValue = absValue / SCALES.million;
  } else if (absValue >= SCALES.thousand) {
    suffix = 'K';
    scaledValue = absValue / SCALES.thousand;
  }
  
  const formatted = scaledValue.toFixed(decimals);
  const result = `${currency}${formatted}${suffix}`;
  
  return value < 0 ? `-${result}` : result;
}

/**
 * Formats a number as a compact percentage (e.g., 1.06K%)
 * @param {number} value - The value to format (as decimal, 0.01 = 1%)
 * @param {object} options - Formatting options
 * @returns {string} - Formatted compact percentage string
 */
function formatCompactPercent(value, options = {}) {
  const { decimals = 2, suffix = '%' } = options;
  
  // Convert to percentage
  const percentValue = value * 100;
  const absValue = Math.abs(percentValue);
  
  let suffixStr = '';
  let scaledValue = absValue;
  
  if (absValue >= SCALES.billion) {
    suffixStr = 'B';
    scaledValue = absValue / SCALES.billion;
  } else if (absValue >= SCALES.million) {
    suffixStr = 'M';
    scaledValue = absValue / SCALES.million;
  } else if (absValue >= SCALES.thousand) {
    suffixStr = 'K';
    scaledValue = absValue / SCALES.thousand;
  }
  
  const formatted = scaledValue.toFixed(decimals);
  const result = `${formatted}${suffixStr}${suffix}`;
  
  return percentValue < 0 ? `-${result}` : result;
}

/**
 * Formats a value based on its type
 * @param {number} value - The value to format
 * @param {string} type - The format type (percent, multiple, ratio, amount, compactPercent)
 * @param {object} options - Formatting options
 * @returns {string} - Formatted string
 */
function formatValue(value, type, options = {}) {
  switch (type) {
    case FORMATS.PERCENT:
      return formatPercent(value, options);
    case FORMATS.MULTIPLE:
      return formatMultiple(value, options);
    case FORMATS.RATIO:
      return formatRatio(value, options);
    case FORMATS.AMOUNT:
      return formatAmount(value, options);
    case FORMATS.COMPACT_PERCENT:
      return formatCompactPercent(value, options);
    default:
      return value.toString();
  }
}

/**
 * Formats a metric value based on its unit
 * @param {number} value - The value to format
 * @param {string} unit - The unit (%, x, ratio, $, million, billion, thousand)
 * @param {object} options - Formatting options
 * @returns {string} - Formatted string
 */
function formatMetric(value, unit, options = {}) {
  const baseOptions = { decimals: options.decimals ?? 2 };
  
  switch (unit) {
    case '%':
      return formatPercent(value, baseOptions);
    case 'x':
      return formatMultiple(value, baseOptions);
    case 'ratio':
      return formatRatio(value, baseOptions);
    case '$':
      return formatAmount(value, { ...baseOptions, currency: '$' });
    case 'million':
      return formatAmount(value * SCALES.million, { ...baseOptions, currency: '$' });
    case 'billion':
      return formatAmount(value * SCALES.billion, { ...baseOptions, currency: '$' });
    case 'thousand':
      return formatAmount(value * SCALES.thousand, { ...baseOptions, currency: '$' });
    default:
      return value.toString();
  }
}

export {
  formatPercent,
  formatMultiple,
  formatRatio,
  formatAmount,
  formatCompactPercent,
  formatValue,
  formatMetric,
  FORMATS,
  SCALES
};