// Process Yahoo Finance data and calculate health scores
// Calculate health score from Yahoo Finance data
export function calculateHealthScore(data) {
  const meta = data.chart.result[0]?.meta;
  if (!meta) return { score: null, grade: 'N/A', rating: 'N/A' };

  const price = meta.regularMarketPrice || 0;
  const previousClose = meta.previousClose || price;
  const changePercent = meta.regularMarketChangePercent || 0;
  
  // Basic health indicators
  let score = 0;
  let scoreCount = 0;
  
  // 1. Price Momentum (20% weight)
  if (changePercent !== null && !isNaN(changePercent)) {
    score += Math.min(5, (changePercent + 20) / 8); // -20% to +20% range maps to 0-5
    scoreCount++;
  }
  
  // 2. 52-week Range Position (20% weight)
  if (meta.fiftyTwoWeekHigh && meta.fiftyTwoWeekLow) {
    const highLowRange = meta.fiftyTwoWeekHigh - meta.fiftyTwoWeekLow;
    if (highLowRange > 0) {
      const position = (price - meta.fiftyTwoWeekLow) / highLowRange;
      score += position * 5;
      scoreCount++;
    }
  }
  
  // 3. Daily Volume Health (20% weight)
  if (meta.regularMarketVolume) {
    const volume = meta.regularMarketVolume;
    if (volume > 1000000) score += 5;
    else if (volume > 500000) score += 4;
    else if (volume > 100000) score += 3;
    else if (volume > 50000) score += 2;
    else score += 1;
    scoreCount++;
  }
  
  // 4. Price vs 52-week Low (20% weight)
  if (meta.fiftyTwoWeekLow) {
    const discount = (price - meta.fiftyTwoWeekLow) / meta.fiftyTwoWeekLow;
    if (discount > 0.2) score += 5;
    else if (discount > 0.1) score += 4;
    else if (discount > -0.1) score += 3;
    else if (discount > -0.3) score += 2;
    else score += 1;
    scoreCount++;
  }
  
  // 5. Daily Range (20% weight)
  if (meta.regularMarketDayHigh && meta.regularMarketDayLow) {
    const dayRange = meta.regularMarketDayHigh - meta.regularMarketDayLow;
    const dayRangePercent = (dayRange / price) * 100;
    if (dayRangePercent < 1) score += 5;
    else if (dayRangePercent < 2) score += 4;
    else if (dayRangePercent < 3) score += 3;
    else if (dayRangePercent < 5) score += 2;
    else score += 1;
    scoreCount++;
  }
  
  // Calculate average score
  const avgScore = scoreCount > 0 ? score / scoreCount : 0;
  const roundedScore = Math.min(5, Math.max(0, avgScore)).toFixed(1);
  
  // Determine grade and rating
  let grade, rating;
  if (parseFloat(roundedScore) >= 4.0) {
    grade = 'A';
    rating = 'Strong Buy';
  } else if (parseFloat(roundedScore) >= 3.5) {
    grade = 'B+';
    rating = 'Buy';
  } else if (parseFloat(roundedScore) >= 3.0) {
    grade = 'B';
    rating = 'Hold';
  } else if (parseFloat(roundedScore) >= 2.5) {
    grade = 'C+';
    rating = 'Underperform';
  } else if (parseFloat(roundedScore) >= 2.0) {
    grade = 'C';
    rating = 'Hold';
  } else if (parseFloat(roundedScore) >= 1.5) {
    grade = 'D+';
    rating = 'Underperform';
  } else if (parseFloat(roundedScore) >= 1.0) {
    grade = 'D';
    rating = 'Sell';
  } else {
    grade = 'F';
    rating = 'Strong Sell';
  }
  
  return { score: parseFloat(roundedScore), grade, rating };
}

// Calculate growth score from Yahoo Finance data
export function calculateGrowthScore(data) {
  const meta = data.chart.result[0]?.meta;
  if (!meta) return null;

  // For daily data, use price momentum as growth proxy
  const changePercent = meta.regularMarketChangePercent || 0;
  const fulldayChangePercent = meta.fulldayChangePercent || changePercent;
  
  let score = 0;
  
  // Score based on price momentum
  if (fulldayChangePercent > 5) score = 5;
  else if (fulldayChangePercent > 3) score = 4.5;
  else if (fulldayChangePercent > 1) score = 4;
  else if (fulldayChangePercent > 0) score = 3.5;
  else if (fulldayChangePercent > -1) score = 3;
  else if (fulldayChangePercent > -3) score = 2.5;
  else if (fulldayChangePercent > -5) score = 2;
  else if (fulldayChangePercent > -10) score = 1.5;
  else score = 1;
  
  return parseFloat(score.toFixed(1));
}

// Calculate value score from Yahoo Finance data
export function calculateValueScore(data) {
  const meta = data.chart.result[0]?.meta;
  if (!meta) return null;

  const price = meta.regularMarketPrice || 0;
  const fiftyTwoWeekLow = meta.fiftyTwoWeekLow || 0;
  const fiftyTwoWeekHigh = meta.fiftyTwoWeekHigh || 0;
  
  if (fiftyTwoWeekLow === 0) return null;

  // Value score based on position within 52-week range
  const range = fiftyTwoWeekHigh - fiftyTwoWeekLow;
  const position = (price - fiftyTwoWeekLow) / range;
  
  let score = 0;
  
  // Lower price relative to 52-week high = higher value score
  if (position < 0.2) score = 5; // Near 52-week low - potentially undervalued
  else if (position < 0.3) score = 4.5;
  else if (position < 0.4) score = 4;
  else if (position < 0.5) score = 3.5;
  else if (position < 0.6) score = 3;
  else if (position < 0.7) score = 2.5;
  else if (position < 0.8) score = 2;
  else if (position < 0.9) score = 1.5;
  else score = 1; // Near 52-week high - potentially overvalued
  
  return parseFloat(score.toFixed(1));
}

// Process Yahoo Finance v8/chart response into dashboard format
export function processYahooFinanceData(symbol, data) {
  if (!data?.chart?.result?.[0]) {
    return getEmptyData(symbol);
  }
  
  const result = data.chart.result[0];
  const meta = result.meta;
  const quote = result.indicators.quote[0];
  
  // Get the most recent valid price values
  const prices = quote.close.filter(p => p !== null && p !== undefined);
  const currentPrice = prices.length > 0 ? prices[prices.length - 1] : meta.regularMarketPrice;
  
  const previousClose = meta.previousClose || currentPrice || 0;
  
  // Calculate health scores
  const overallHealth = calculateHealthScore(data);
  const growthScore = calculateGrowthScore(data);
  const valueScore = calculateValueScore(data);
  
  // Build categories with calculated metrics
  const categories = [
    {
      category: 'Growth',
      categoryScore: growthScore,
      metrics: [
        { key: 'dailyReturn', value: (meta.regularMarketChangePercent || 0) / 100, percentile: 50, score: growthScore, unit: '%' },
        { key: 'weeklyReturn', value: 0, percentile: 50, score: growthScore, unit: '%' },
        { key: 'monthlyReturn', value: 0, percentile: 50, score: growthScore, unit: '%' }
      ]
    },
    {
      category: 'Value',
      categoryScore: valueScore,
      metrics: [
        { key: 'positionIn52WkRange', value: ((currentPrice - (meta.fiftyTwoWeekLow || 0)) / (meta.fiftyTwoWeekHigh || 1)) * 100, percentile: 50, score: valueScore, unit: '%' },
        { key: 'momentumScore', value: 0, percentile: 50, score: valueScore, unit: 'score' }
      ]
    }
  ];
  
  return {
    symbol: symbol.toUpperCase(),
    name: meta.longName || symbol.toUpperCase(),
    exchange: meta.exchangeName || 'NASDAQ',
    currency: meta.currency || 'USD',
    lastUpdated: new Date().toISOString(),
    price: {
      current: currentPrice || 0,
      previousClose: previousClose,
      change: (currentPrice || 0) - previousClose,
      changePercent: meta.regularMarketChangePercent || 0,
      marketCap: meta.marketCap?.[0] || 0,
      open: quote.open[0] || 0,
      high: meta.regularMarketDayHigh?.real || meta.fiftyTwoWeekHigh || 0,
      low: meta.regularMarketDayLow?.real || meta.fiftyTwoWeekLow || 0,
      volume: quote.volume[0] || 0,
      avgVolume: meta.averageDailyVolume3Month || 0,
      fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh || 0,
      fiftyTwoWeekLow: meta.fiftyTwoWeekLow || 0
    },
    afterHours: meta.postMarketPrice || 0,
    fairValue: (currentPrice || 0) * 1.1,
    overallHealth: overallHealth,
    categories: categories
  };
}

// Get empty data fallback
function getEmptyData(symbol) {
  return {
    symbol: symbol.toUpperCase(),
    name: symbol.toUpperCase(),
    exchange: 'N/A',
    currency: 'USD',
    lastUpdated: new Date().toISOString(),
    price: {
      current: 0,
      previousClose: 0,
      change: 0,
      changePercent: 0,
      marketCap: 0,
      open: 0,
      high: 0,
      low: 0,
      volume: 0,
      avgVolume: 0,
      fiftyTwoWeekHigh: 0,
      fiftyTwoWeekLow: 0
    },
    afterHours: 0,
    fairValue: 0,
    overallHealth: {
      score: null,
      grade: 'N/A',
      rating: 'N/A'
    },
    categories: []
  };
}
