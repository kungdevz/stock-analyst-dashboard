// Stock state management for dashboard

import { processYahooFinanceData } from './process-data.js';

// Yahoo Finance API v8/chart endpoint - works for all regions
const YAHOO_CHART_API = 'https://query1.finance.yahoo.com/v8/finance/chart';

let stocks = null;
let currentStock = null;
let loadingError = null;

/**
 * Validates stock data against schema requirements
 * @param {Object} data - Stock data to validate
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
function validateStockData(data) {
  const errors = [];

  if (!data || typeof data !== 'object') {
    errors.push('Data must be an object');
    return { valid: false, errors };
  }

  if (!data.symbol) {
    errors.push('Missing required field: symbol');
  }

  if (data.price && typeof data.price !== 'object') {
    errors.push('Price must be an object');
  }

  if (data.categories && !Array.isArray(data.categories)) {
    errors.push('Categories must be an array');
  }

  // Validate categories structure
  if (data.categories && Array.isArray(data.categories)) {
    for (const category of data.categories) {
      if (!category.category) {
        errors.push('Category missing name');
      }
      if (!category.metrics || !Array.isArray(category.metrics)) {
        errors.push(`Category ${category.category || 'unnamed'} missing metrics array`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Gets current stock data
 * @returns {Object|null} - Current stock data or null
 */
function getCurrentStock() {
  return currentStock;
}

/**
 * Sets current stock data
 * @param {Object} stock - Stock data to set
 */
function setStock(stock) {
  currentStock = stock;
}

/**
 * Loads all stock data from index.json
 * @returns {Promise<Array>} - Array of stock data objects
 */
async function loadAllStocks() {
  if (stocks !== null) {
    return stocks;
  }

  try {
    const response = await fetch('data/index.json');
    if (!response.ok) {
      throw new Error(`Failed to load index.json: ${response.status}`);
    }

    const indexData = await response.json();
    stocks = [];

    for (const stockInfo of indexData.stocks) {
      try {
        const stockResponse = await fetch(`data/${stockInfo.file}`);
        if (!stockResponse.ok) {
          console.warn(`Failed to load ${stockInfo.file}: ${stockResponse.status}`);
          continue;
        }

        const stockData = await stockResponse.json();
        
        // Validate the data
        const validation = validateStockData(stockData);
        if (!validation.valid) {
          console.error(`Validation errors for ${stockInfo.symbol}:`, validation.errors);
        }

        stocks.push(stockData);
      } catch (error) {
        console.error(`Error loading stock ${stockInfo.symbol}:`, error);
      }
    }

    return stocks;
  } catch (error) {
    console.error('Error loading stocks:', error);
    throw error;
  }
}

/**
 * Fetches stock data directly from Yahoo Finance API
 * @param {string} symbol - Stock symbol to fetch
 * @returns {Promise<Object|null>} - Stock data or null
 */
async function fetchStock(symbol) {
  try {
    const upperSymbol = symbol.toUpperCase();
    const response = await fetch(
      `${YAHOO_CHART_API}/${upperSymbol}?range=1d&interval=1m&indicators=quote&includePrePost=false`,
      {
        headers: {
          'Accept': 'application/json'
        }
      }
    );
    
    if (!response.ok) {
      throw new Error(`Failed to fetch stock data: ${response.status}`);
    }
    
    const data = await response.json();
    const processedData = processYahooFinanceData(upperSymbol, data);
    
    if (!stocks) stocks = [];
    stocks.push(processedData);
    currentStock = processedData;
    
    return processedData;
  } catch (error) {
    console.error('Error fetching stock from Yahoo Finance:', error);
    return null;
  }
}

/**
 * Fetches stock data from server (legacy fallback)
 * @param {string} symbol - Stock symbol to fetch
 * @returns {Promise<Object|null>} - Stock data or null
 */
async function fetchStockFromServer(symbol) {
  try {
    const response = await fetch(`http://localhost:3000/api/stock/${symbol}`);
    
    if (!response.ok) {
      if (response.status === 401) {
        const data = await response.json();
        if (data.error === 'Token expired or missing') {
          console.log('Token expired, please authenticate first');
          return null;
        }
      }
      throw new Error(`Failed to fetch stock data: ${response.statusText}`);
    }
    
    return await response.json();
  } catch (error) {
    console.error('Error fetching stock from server:', error);
    return null;
  }
}

/**
 * Loads stock data from file with fallback to N/A values
 * @param {string} symbol - Stock symbol to load
 * @returns {Promise<Object>} - Stock data with N/A fallbacks
 */
async function loadStockWithFallback(symbol) {
  const stockData = await fetchStock(symbol);
  
  if (stockData) {
    return stockData;
  }
  
  // Fallback: return empty stock data with N/A values for layout testing
  console.log(`No data found for ${symbol}, using N/A fallback`);
  return {
    symbol: symbol.toUpperCase(),
    name: symbol.toUpperCase(),
    exchange: 'N/A',
    currency: 'USD',
    lastUpdated: null,
    price: {
      current: null,
      previousClose: null,
      change: null,
      changePercent: null,
      marketCap: null,
      open: null,
      high: null,
      low: null,
      volume: null,
      avgVolume: null,
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null
    },
    afterHours: null,
    fairValue: null,
    overallHealth: {
      score: null,
      grade: 'N/A',
      rating: 'N/A'
    },
    categories: []
  };
}

/**
 * Gets the last error encountered during loading
 * @returns {string|null} - Error message or null
 */
function getError() {
  return loadingError;
}

/**
 * Clears any error state
 */
function clearError() {
  loadingError = null;
}

/**
 * Gets all available stock symbols
 * @returns {string[]} - Array of stock symbols
 */
function getStockSymbols() {
  if (!stocks) {
    return [];
  }
  return stocks.map(s => s.symbol);
}

/**
 * Gets stock info from index for a symbol
 * @param {string} symbol - Stock symbol
 * @returns {Object|null} - Stock info or null
 */
function getStockInfo(symbol) {
  if (!stocks) {
    return null;
  }
  return stocks.find(s => s.symbol === symbol) || null;
}

export {
  loadAllStocks,
  getCurrentStock,
  setStock,
  fetchStock,
  loadStockWithFallback,
  validateStockData,
  getError,
  clearError,
  getStockSymbols,
  getStockInfo,
  fetchStockFromServer
};
