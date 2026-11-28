// Render utilities for stock analyst dashboard

const CATEGORY_ORDER = [
  'price-momentum',
  'profitability',
  'cash-flow',
  'growth',
  'relative-value'
];

const CATEGORY_NAMES = {
  'price-momentum': 'Price Momentum',
  'profitability': 'Profitability',
  'cash-flow': 'Cash Flow',
  'growth': 'Growth',
  'relative-value': 'Relative Value'
};

const CATEGORY_COLORS = {
  'price-momentum': '#3b82f6',
  'profitability': '#22c55e',
  'cash-flow': '#eab308',
  'growth': '#8b5cf6',
  'relative-value': '#ec4899'
};

const CATEGORY_ALIASES = {
  'price momentum': 'price-momentum',
  'profitability': 'profitability',
  'cash flow': 'cash-flow',
  'growth': 'growth',
  'relative value': 'relative-value'
};

/**
 * Renders an SVG circular gauge showing overall health score (0-5)
 * @param {number} score - Overall health score (0-5)
 * @returns {string} - SVG HTML string
 */
function renderGauge(score) {
  // Clamp score to 0-5 range
  const normalizedScore = Math.max(0, Math.min(5, score || 0));
  const percentage = (normalizedScore / 5) * 100;
  
  // Calculate arc length (0-270 degrees, starting from -90 degrees)
  const size = 120;
  const strokeWidth = 10;
  const center = size / 2;
  const radius = center - strokeWidth;
  const circumference = 2 * Math.PI * radius;
  
  // Map score to angle: 0=270° (top), 5=0° (right)
  const startAngle = 270; // Top of circle
  const endAngle = 270 - (normalizedScore / 5) * 270; // 270 degrees total arc
  
  // Calculate SVG path coordinates
  const startRad = (startAngle - 90) * Math.PI / 180;
  const endRad = (endAngle - 90) * Math.PI / 180;
  
  const startX = center + radius * Math.cos(startRad);
  const startY = center + radius * Math.sin(startRad);
  const endX = center + radius * Math.cos(endRad);
  const endY = center + radius * Math.sin(endRad);
  
  // Determine arc sweep direction
  const largeArcFlag = (normalizedScore / 5) > 0.5 ? 1 : 0;
  
  // Create SVG path
  const pathData = `M ${startX} ${startY} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${endX} ${endY}`;
  
  // Calculate color based on score
  let gaugeColor = '#ef4444'; // Red for poor (0-1)
  if (normalizedScore >= 1) gaugeColor = '#f97316'; // Orange (1-2)
  if (normalizedScore >= 2) gaugeColor = '#eab308'; // Yellow (2-3)
  if (normalizedScore >= 3) gaugeColor = '#22c55e'; // Green (3-4)
  if (normalizedScore >= 4) gaugeColor = '#16a34a'; // Dark green (4-5)
  
  // Calculate grade letter
  let grade = 'F';
  if (normalizedScore >= 4.5) grade = 'A';
  else if (normalizedScore >= 3.5) grade = 'B';
  else if (normalizedScore >= 2.5) grade = 'C';
  else if (normalizedScore >= 1.5) grade = 'D';
  
  // Calculate rating text
  let rating = 'Poor';
  if (normalizedScore >= 1) rating = 'Weak';
  if (normalizedScore >= 2) rating = 'Fair';
  if (normalizedScore >= 3) rating = 'Good';
  if (normalizedScore >= 4) rating = 'Great';
  
  return `
    <div class="gauge-container" style="display: flex; flex-direction: column; align-items: center; gap: 0.5rem;">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="gauge-svg">
        <!-- Background arc (full 270°) -->
        <circle
          cx="${center}"
          cy="${center}"
          r="${radius}"
          fill="none"
          stroke="#334155"
          stroke-width="${strokeWidth}"
        />
        <!-- Score arc -->
        <path
          d="${pathData}"
          fill="none"
          stroke="${gaugeColor}"
          stroke-width="${strokeWidth}"
          stroke-linecap="round"
          class="gauge-arc"
        />
        <!-- Center text -->
        <text
          x="${center}"
          y="${center - 5}"
          text-anchor="middle"
          font-size="24"
          font-weight="700"
          fill="var(--text-primary)"
        >${normalizedScore.toFixed(1)}</text>
        <text
          x="${center}"
          y="${center + 18}"
          text-anchor="middle"
          font-size="10"
          fill="var(--text-secondary)"
        >/ 5</text>
        <text
          x="${center}"
          y="${center + 32}"
          text-anchor="middle"
          font-size="10"
          font-weight="600"
          fill="${gaugeColor}"
        >${grade}</text>
      </svg>
      <span class="gauge-rating" style="font-size: 0.875rem; font-weight: 600; color: ${gaugeColor};">
        ${rating}
      </span>
    </div>
  `;
}

/**
 * Renders a category card showing category name and average score
 * @param {string} category - Category ID (from CATEGORY_ORDER)
 * @param {Array} metrics - Array of metric objects with score property
 * @returns {string} - HTML string for category card
 */
function renderCategoryCard(category, metrics) {
  const categoryName = CATEGORY_NAMES[category] || category;
  const categoryColor = CATEGORY_COLORS[category] || '#94a3b8';
  
  // Calculate average score
  let avgScore = 0;
  let metricCount = 0;
  
  if (metrics && metrics.length > 0) {
    const totalScore = metrics.reduce((sum, m) => sum + (m.score || 0), 0);
    avgScore = (totalScore / metrics.length).toFixed(1);
    metricCount = metrics.length;
  }
  
  // Determine card status
  const isEmpty = !metrics || metrics.length === 0;
  
  if (isEmpty) {
    return `
      <div class="category-card" style="
        background-color: var(--bg-primary);
        border-radius: 8px;
        padding: var(--spacing-lg);
        border: 1px solid var(--border-color);
      ">
        <div class="category-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--spacing-md);">
          <h3 class="category-title" style="font-size: 1rem; font-weight: 600; color: var(--text-secondary);">
            ${categoryName}
          </h3>
          <span class="metric-count" style="font-size: 0.75rem; color: var(--text-muted);">
            ${metricCount} metrics
          </span>
        </div>
        <div class="category-content" style="padding: 1rem 0;">
          <div class="score-display" style="text-align: center; color: var(--text-secondary);">
            <span style="font-size: 0.875rem; display: block;">No metric data</span>
          </div>
        </div>
      </div>
    `;
  }
  
  // Calculate score color
  let scoreColor = '#ef4444';
  if (avgScore >= 1) scoreColor = '#f97316';
  if (avgScore >= 2) scoreColor = '#eab308';
  if (avgScore >= 3) scoreColor = '#22c55e';
  if (avgScore >= 4) scoreColor = '#16a34a';
  
  return `
    <div class="category-card" style="
      background-color: var(--bg-primary);
      border-radius: 8px;
      padding: var(--spacing-lg);
      border: 1px solid var(--border-color);
    ">
      <div class="category-header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--spacing-md);">
        <h3 class="category-title" style="font-size: 1rem; font-weight: 600; color: var(--text-secondary);">
          ${categoryName}
        </h3>
        <span class="metric-count" style="font-size: 0.75rem; color: var(--text-muted);">
          ${metricCount} metrics
        </span>
      </div>
      <div class="category-content" style="padding: 1rem 0;">
        <div class="score-display" style="text-align: center;">
          <span class="score-value" style="font-size: 2.5rem; font-weight: 700; font-family: var(--font-mono); color: ${scoreColor};">
            ${avgScore}
          </span>
          <span style="font-size: 0.875rem; color: var(--text-secondary);">/ 5</span>
        </div>
      </div>
      <div class="category-bar" style="
        margin-top: var(--spacing-md);
        height: 4px;
        background-color: var(--bg-secondary);
        border-radius: 2px;
        overflow: hidden;
      ">
        <div class="category-fill" style="
          width: ${(avgScore / 5) * 100}%;
          height: 100%;
          background-color: ${categoryColor};
          border-radius: 2px;
          transition: width 0.3s ease;
        "></div>
      </div>
    </div>
  `;
}

/**
 * Normalizes a category name to its canonical ID
 * @param {string} categoryName - Category display name (e.g., "Price Momentum")
 * @returns {string} - Canonical category ID (e.g., "price-momentum")
 */
function normalizeCategoryName(categoryName) {
  const normalized = categoryName.toLowerCase().trim();
  return CATEGORY_ALIASES[normalized] || normalized.replace(/\s+/g, '-');
}

/**
 * Formats a metric value based on its unit
 * @param {number} value - The value to format
 * @param {string} unit - The unit (%, x, ratio, $, etc.)
 * @returns {string} - Formatted value string
 */
function formatMetricValue(value, unit) {
  if (unit === '%') {
    return `${(value * 100).toFixed(1)}%`;
  } else if (unit === 'x') {
    return `${value.toFixed(2)}x`;
  } else if (unit === 'ratio') {
    return `${value.toFixed(2)}`;
  } else if (unit === '$') {
    return `$${value.toFixed(2)}`;
  } else if (unit === 'days') {
    return `${value.toFixed(0)} days`;
  }
  return value.toString();
}

/**
 * Renders a percentile progress bar
 * @param {number} percentile - Percentile value (0-100)
 * @returns {string} - HTML for progress bar
 */
function renderPercentileBar(percentile) {
  const value = Math.max(0, Math.min(100, percentile || 0));
  let barColor = '#ef4444';
  if (value >= 20) barColor = '#f97316';
  if (value >= 40) barColor = '#eab308';
  if (value >= 60) barColor = '#22c55e';
  if (value >= 80) barColor = '#16a34a';
  
  return `
    <div class="percentile-bar-container" style="
      width: 100%;
      max-width: 120px;
      height: 8px;
      background-color: var(--bg-primary);
      border-radius: 4px;
      overflow: hidden;
    ">
      <div class="percentile-bar-fill" style="
        width: ${value}%;
        height: 100%;
        background-color: ${barColor};
        border-radius: 4px;
        transition: width 0.3s ease;
      "></div>
    </div>
  `;
}

/**
 * Renders a score badge
 * @param {number|null} score - Score value (0-5 or null)
 * @returns {string} - HTML for score badge
 */
function renderScoreBadge(score) {
  if (score === null || score === undefined) {
    return `<span class="score-badge" style="color: var(--text-muted);">n/a</span>`;
  }
  
  const value = Math.max(0, Math.min(5, score));
  let badgeColor = '#ef4444';
  let badgeText = 'Poor';
  
  if (value >= 1) { badgeColor = '#f97316'; badgeText = 'Weak'; }
  if (value >= 2) { badgeColor = '#eab308'; badgeText = 'Fair'; }
  if (value >= 3) { badgeColor = '#22c55e'; badgeText = 'Good'; }
  if (value >= 4) { badgeColor = '#16a34a'; badgeText = 'Great'; }
  
  return `
    <span class="score-badge" style="
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 24px;
      background-color: ${badgeColor};
      color: white;
      border-radius: 4px;
      font-size: 0.75rem;
      font-weight: 600;
    ">${value.toFixed(1)}</span>
  `;
}

/**
 * Renders a detail table for metrics with search, sort, and filter controls
 * @param {Array} metrics - Array of metric objects
 * @param {Object} catalog - Metrics catalog for metric metadata
 * @returns {string} - Complete HTML for detail table section
 */
function renderDetailTable(metrics, catalog) {
  if (!metrics || metrics.length === 0) {
    return `
      <div class="detail-table-section" style="
        background-color: var(--bg-secondary);
        border-radius: 12px;
        padding: var(--spacing-xl);
        border: 1px solid var(--border-color);
      ">
        <div class="empty-state" style="text-align: center; padding: var(--spacing-xl); color: var(--text-muted);">
          <p>No metrics available for this category</p>
        </div>
      </div>
    `;
  }

  // Build catalog lookup
  const catalogLookup = {};
  if (catalog && catalog.metrics) {
    catalog.metrics.forEach(m => { catalogLookup[m.key] = m; });
  } else if (catalog && catalog.categories) {
    catalog.categories.forEach(cat => {
      if (cat.metrics) {
        cat.metrics.forEach(m => { catalogLookup[m.key] = m; });
      }
    });
  }

  // Generate table rows
  const rowsHTML = metrics.map(metric => {
    const metricName = catalogLookup[metric.key]?.name || metric.key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
    const value = formatMetricValue(metric.value, metric.unit);
    const percentile = metric.percentile !== undefined && metric.percentile !== null ? metric.percentile : 50;
    const score = metric.score;

    return `
      <tr class="table-row" data-key="${metric.key}" data-score="${score !== null && score !== undefined ? score : -1}">
        <td class="metric-name-cell" style="padding: var(--spacing-sm) var(--spacing-md); color: var(--text-primary); font-weight: 500;">
          ${metricName}
        </td>
        <td class="metric-value-cell" style="padding: var(--spacing-sm) var(--spacing-md); font-family: var(--font-mono); color: var(--text-primary);">
          ${value}
        </td>
        <td class="percentile-cell" style="padding: var(--spacing-sm) var(--spacing-md);">
          ${renderPercentileBar(percentile)}
        </td>
        <td class="score-cell" style="padding: var(--spacing-sm) var(--spacing-md);">
          ${renderScoreBadge(score)}
        </td>
      </tr>
    `;
  }).join('');

  // Filter options
  const filterOptions = [0, 1, 2, 3, 4, 5].map(score => 
    `<option value="${score}">${score === 0 ? 'Min Score 0' : `Min Score ${score}`}</option>`
  ).join('');
  const allOption = '<option value="-1">All</option>';
  const minScoreOptions = allOption + filterOptions;

  return `
    <div class="detail-table-section" style="
      background-color: var(--bg-secondary);
      border-radius: 12px;
      padding: var(--spacing-xl);
      border: 1px solid var(--border-color);
    ">
      <div class="table-controls" style="
        display: flex;
        flex-wrap: wrap;
        gap: var(--spacing-md);
        margin-bottom: var(--spacing-md);
        padding-bottom: var(--spacing-md);
        border-bottom: 1px solid var(--border-color);
      ">
        <!-- Search Control -->
        <div class="search-control" style="flex: 1; min-width: 200px;">
          <label for="table-search" class="visually-hidden">Search Metrics</label>
          <input 
            type="text" 
            id="table-search" 
            placeholder="Search metrics..." 
            class="table-search-input" 
            style="
              width: 100%;
              background-color: var(--bg-primary);
              color: var(--text-primary);
              border: 1px solid var(--border-color);
              padding: 0.5rem 0.75rem;
              border-radius: 6px;
              font-size: 0.875rem;
              transition: border-color 0.2s;
            "
          />
        </div>
        
        <!-- Min Score Filter -->
        <div class="min-score-filter" style="min-width: 140px;">
          <label for="min-score-filter" class="visually-hidden">Minimum Score</label>
          <select 
            id="min-score-filter" 
            class="table-filter-select"
            style="
              width: 100%;
              background-color: var(--bg-primary);
              color: var(--text-primary);
              border: 1px solid var(--border-color);
              padding: 0.5rem 0.75rem;
              border-radius: 6px;
              font-size: 0.875rem;
              cursor: pointer;
            "
          >
            ${minScoreOptions}
          </select>
        </div>
      </div>
      
      <!-- Table Container -->
      <div class="table-container" style="overflow-x: auto;">
        <table class="detail-table" style="
          width: 100%;
          border-collapse: collapse;
          font-size: 0.875rem;
        ">
          <thead style="background-color: var(--bg-primary);">
            <tr>
              <th class="table-header" style="padding: var(--spacing-sm) var(--spacing-md); text-align: left; font-weight: 600; color: var(--text-secondary); cursor: pointer; user-select: none; transition: background-color 0.2s;" data-column="metric">
                Metric
              </th>
              <th class="table-header" style="padding: var(--spacing-sm) var(--spacing-md); text-align: left; font-weight: 600; color: var(--text-secondary); cursor: pointer; user-select: none; transition: background-color 0.2s;" data-column="value">
                Value
              </th>
              <th class="table-header" style="padding: var(--spacing-sm) var(--spacing-md); text-align: center; font-weight: 600; color: var(--text-secondary); cursor: pointer; user-select: none; transition: background-color 0.2s;" data-column="percentile">
                Percentile
              </th>
              <th class="table-header" style="padding: var(--spacing-sm) var(--spacing-md); text-align: center; font-weight: 600; color: var(--text-secondary); cursor: pointer; user-select: none; transition: background-color 0.2s;" data-column="score">
                Score
              </th>
            </tr>
          </thead>
          <tbody>
            ${rowsHTML}
          </tbody>
        </table>
      </div>
      
      <style>
        .detail-table-section .table-header:hover {
          background-color: var(--bg-tertiary);
        }
        .detail-table-section .table-row:not(:last-child) {
          border-bottom: 1px solid var(--border-color);
        }
        .detail-table-section .table-row:hover {
          background-color: rgba(59, 130, 246, 0.1);
        }
        .detail-table-section .table-search-input:focus {
          outline: none;
          border-color: var(--accent-blue);
        }
        .detail-table-section .table-filter-select:focus {
          outline: none;
          border-color: var(--accent-blue);
        }
      </style>
    </div>
  `;
}

/**
 * Renders the overall health section with gauge and category cards
 * @param {Object} stockData - Stock data object
 * @returns {string} - Complete HTML for health section
 */
function renderHealthSection(stockData) {
  const overallHealth = stockData.overallHealth || {};
  const overallScore = overallHealth.score || 0;
  const categories = stockData.categories || [];
  
  // Build a map of category ID to metrics
  const categoryMap = {};
  categories.forEach(cat => {
    const catId = normalizeCategoryName(cat.category);
    categoryMap[catId] = {
      category: cat.category,
      metrics: cat.metrics || []
    };
  });
  
  // Render gauge
  const gaugeHTML = renderGauge(overallScore);
  
  // Render category cards in catalog order
  let categoryCardsHTML = '';
  CATEGORY_ORDER.forEach(catId => {
    const catData = categoryMap[catId];
    if (catData) {
      categoryCardsHTML += renderCategoryCard(catId, catData.metrics);
    } else {
      categoryCardsHTML += renderCategoryCard(catId, []);
    }
  });
  
  return `
    <section class="health-section" style="
      margin-bottom: var(--spacing-xl);
      background-color: var(--bg-secondary);
      border-radius: 12px;
      padding: var(--spacing-xl);
      border: 1px solid var(--border-color);
    ">
      <h2 class="section-title" style="font-size: 1.25rem; margin-bottom: var(--spacing-lg); color: var(--text-primary);">
        Overall Health
      </h2>
      
      <div class="health-content" style="display: flex; flex-direction: column; gap: var(--spacing-xl);">
        <!-- Gauge -->
        <div class="gauge-wrapper" style="display: flex; flex-direction: column; align-items: center; padding: var(--spacing-lg); background-color: var(--bg-primary); border-radius: 8px;">
          ${gaugeHTML}
        </div>
        
        <!-- Category Cards -->
        <div class="category-cards-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--spacing-md);">
          ${categoryCardsHTML}
        </div>
      </div>
    </section>
  `;
}

export {
  renderGauge,
  renderCategoryCard,
  renderHealthSection,
  renderDetailTable,
  renderPercentileBar,
  renderScoreBadge,
  formatMetricValue,
  normalizeCategoryName,
  CATEGORY_ORDER,
  CATEGORY_NAMES,
  CATEGORY_COLORS
};