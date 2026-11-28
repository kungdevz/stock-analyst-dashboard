# Technical Design: Side-by-Side Stock Comparison View

## Overview

This design adds a side-by-side comparison view to the stock analyst dashboard, enabling simultaneous viewing of TSLA and UNKNOWN2 stock data. The comparison view displays health scores, category scores (radar/bar chart), strengths/weaknesses panels, and key metrics in parallel for both stocks. A toggle button allows switching between single-stock and comparison views.

## Technology Stack

- **Framework**: Vanilla JavaScript (ES modules)
- **Charts**: Chart.js (CDN)
- **CSS**: Existing CSS framework with new comparison-specific styles
- **Data Format**: JSON from `data/TSLA.json` and `data/UNKNOWN2.json`
- **Build Tools**: None required; works with static file server

## Key Design Decisions

### 1. Comparison View Architecture

The comparison view reuses existing rendering functions but doubles the layout. Key principles:

- **No duplication of logic**: The comparison view calls the same rendering functions but passes both stocks as parameters
- **CSS Grid for layout**: Uses `display: grid` with `grid-template-columns: 1fr 1fr` for side-by-side display
- **Responsive design**: On mobile (< 768px), stacks vertically using media queries
- **State-driven**: Comparison mode is toggled via a boolean flag in `StockDashboard` class

### 2. Toggle Mechanism

- **State**: `StockDashboard.comparisonMode` (boolean)
- **UI Control**: "Compare" button in header (toggles between "Compare" and "Single View")
- **Behavior**: 
  - When enabled, both stocks load and display side-by-side
  - When disabled, reverts to single-stock view with dropdown selection
  - Preserves last-selected stocks when toggling

### 3. Chart Enhancements

The existing `radarBarChart` and `topBottomPanels` functions in `charts.js` are extended to support dual-stock rendering:

- **Dual-stock radar chart**: Each stock's category scores render as a separate dataset with distinct colors
- **Side-by-side top/bottom panels**: Each stock's strengths/weaknesses rendered in separate columns
- **Color coding**: Uses existing category color scheme with stock-specific overrides

## Files to Modify

### 1. index.html

**Changes**:
- Add comparison view section after existing stock overview section
- Add container elements for comparison content
- Move comparison section into main dashboard flow

**New HTML Structure**:

```html
<!-- Comparison View Section -->
<section id="comparison-section" class="comparison-section hidden">
  <h2 class="section-title">Stock Comparison</h2>
  <div id="comparison-content" class="comparison-content">
    <!-- Left Stock Column -->
    <div class="comparison-stock-column" id="stock-1-col">
      <!-- Stock 1 content rendered here -->
    </div>
    
    <!-- Right Stock Column -->
    <div class="comparison-stock-column" id="stock-2-col">
      <!-- Stock 2 content rendered here -->
    </div>
  </div>
</section>
```

**Existing Elements to Reuse**:
- `#health-content` → duplicated for each stock column
- `#radar-section` → duplicated for each stock column
- `#strengths-weaknesses-container` → duplicated for each stock column

### 2. dashboard.js

**Changes**:

#### Add Comparison View Properties

```javascript
class StockDashboard {
  constructor() {
    // ... existing properties
    
    this.comparisonMode = false;
    this.stock1Symbol = 'TSLA';
    this.stock2Symbol = 'UNKNOWN2';
    this.comparisonSection = document.getElementById('comparison-section');
    this.comparisonContent = document.getElementById('comparison-content');
    this.stock1Col = document.getElementById('stock-1-col');
    this.stock2Col = document.getElementById('stock-2-col');
    
    this.init();
  }
```

#### Add Toggle Methods

```javascript
toggleComparisonMode() {
  this.comparisonMode = !this.comparisonMode;
  
  if (this.comparisonMode) {
    this.showComparisonView();
    document.getElementById('compare-btn').textContent = 'Single View';
  } else {
    this.hideComparisonView();
    document.getElementById('compare-btn').textContent = 'Compare';
  }
}

showComparisonView() {
  this.comparisonSection.classList.remove('hidden');
  this.healthSection.classList.add('hidden');
  this.populateStockSelector(true); // Populate with both stocks
  this.loadComparisonData();
}

hideComparisonView() {
  this.comparisonSection.classList.add('hidden');
  this.healthSection.classList.remove('hidden');
  this.populateStockSelector(false); // Show all stocks
  this.loadStockData(this.stockSelector.value);
}
```

#### Add loadComparisonData Method

```javascript
async loadComparisonData() {
  await Promise.all([
    this.loadStockData(this.stock1Symbol, true),
    this.loadStockData(this.stock2Symbol, true)
  ]);
  
  this.renderComparisonRadarChart();
  this.renderComparisonTopBottomPanels();
}
```

#### Add renderComparisonRadarChart Method

This method creates a dual-stock radar chart showing both stocks' category scores side-by-side.

```javascript
renderComparisonRadarChart() {
  const container = document.getElementById('radar-section');
  if (!container) return;
  
  container.innerHTML = '';
  
  // Create title
  const title = document.createElement('h2');
  title.className = 'section-title';
  title.textContent = 'Category Health Comparison';
  container.appendChild(title);
  
  // Create chart container
  const chartContainer = document.createElement('div');
  chartContainer.style.backgroundColor = 'var(--bg-primary)';
  chartContainer.style.borderRadius = '12px';
  chartContainer.style.padding = '1rem';
  chartContainer.style.border = '1px solid var(--border-color)';
  chartContainer.style.marginBottom = '1rem';
  chartContainer.style.maxWidth = '800px';
  chartContainer.style.margin = '0 auto';
  
  const chartTitle = document.createElement('h3');
  chartTitle.style.margin = '0 0 1rem 0';
  chartTitle.style.fontSize = '1rem';
  chartTitle.style.color = 'var(--text-secondary)';
  chartTitle.textContent = 'Category Averages (Radar Chart)';
  
  const canvas = document.createElement('canvas');
  canvas.id = 'comparison-radar-chart-canvas';
  canvas.style.width = '100%';
  canvas.style.maxWidth = '600px';
  canvas.style.height = '400px';
  canvas.style.margin = '0 auto';
  
  chartContainer.appendChild(chartTitle);
  chartContainer.appendChild(canvas);
  container.appendChild(chartContainer);
  
  // Render chart
  this.comparisonRadarChart = renderComparisonRadarChart(
    [this.getStockData(this.stock1Symbol), this.getStockData(this.stock2Symbol)],
    ['TSLA', 'UNKNOWN2']
  );
}
```

#### Add renderComparisonTopBottomPanels Method

```javascript
renderComparisonTopBottomPanels() {
  const container = document.getElementById('strengths-weaknesses-container');
  if (!container) return;
  
  const stock1Data = this.getStockData(this.stock1Symbol);
  const stock2Data = this.getStockData(this.stock2Symbol);
  
  // Flatten metrics for both stocks
  const allMetrics1 = this.flattenMetrics(stock1Data);
  const allMetrics2 = this.flattenMetrics(stock2Data);
  
  // Render side-by-side panels
  container.innerHTML = `
    <div class="comparison-top-bottom-container">
      <div class="top-bottom-panel" id="stock-1-panels">
        <!-- Stock 1 panels -->
      </div>
      <div class="top-bottom-panel" id="stock-2-panels">
        <!-- Stock 2 panels -->
      </div>
    </div>
  `;
  
  // Render panels for each stock
  const stock1Panel = document.getElementById('stock-1-panels');
  const stock2Panel = document.getElementById('stock-2-panels');
  
  if (stock1Panel) {
    topBottomPanels(allMetrics1, stock1Panel, 5, {
      catalog: { categories: stock1Data.categories || [] }
    });
  }
  
  if (stock2Panel) {
    topBottomPanels(allMetrics2, stock2Panel, 5, {
      catalog: { categories: stock2Data.categories || [] }
    });
  }
}
```

#### Add Helper Methods

```javascript
getStockData(symbol) {
  return this.stocks?.find(s => s.symbol === symbol);
}

flattenMetrics(stockData) {
  const metrics = [];
  if (stockData.categories && Array.isArray(stockData.categories)) {
    stockData.categories.forEach(cat => {
      if (cat.metrics && Array.isArray(cat.metrics)) {
        metrics.push(...cat.metrics);
      }
    });
  }
  return metrics;
}
```

#### Modify loadStockData for Comparison Mode

```javascript
async loadStockData(symbol, isComparison = false) {
  if (!isComparison) {
    // Original single-stock logic
  } else {
    // Store stock data for comparison
    if (!this.stocks) {
      await loadAllStocks();
    }
  }
  
  const stockData = await loadStock(symbol);
  if (!stockData) {
    // Error handling
    return;
  }
  
  // Store for comparison
  if (!this.comparisonStocks) {
    this.comparisonStocks = {};
  }
  this.comparisonStocks[symbol] = stockData;
  
  // Update display
  if (!isComparison) {
    this.updateStockDisplay(stockData);
    this.updateCharts(stockData);
    // ... existing logic
  }
}
```

### 3. render.js

**No changes required**. The existing `renderHealthSection` function can be used for both stocks independently. Each stock column will call `renderHealthSection(stockData)` with its respective data.

### 4. charts.js

**Changes**:

#### Add renderComparisonRadarChart Function

```javascript
/**
 * Renders a side-by-side radar chart comparing two stocks' category scores
 * @param {Array} stocks - Array of two stock data objects
 * @param {Array} labels - Array of two stock symbols
 * @returns {Chart|null} - Chart instance or null
 */
function renderComparisonRadarChart(stocks, labels) {
  if (!stocks || stocks.length !== 2 || !labels || labels.length !== 2) {
    console.error('renderComparisonRadarChart: Expected exactly 2 stocks and 2 labels');
    return null;
  }

  const container = document.getElementById('comparison-radar-chart-canvas');
  if (!container) {
    console.error('Container with ID "comparison-radar-chart-canvas" not found');
    return null;
  }

  // Clear container and add canvas
  container.innerHTML = '';
  
  const canvas = document.createElement('canvas');
  canvas.id = 'comparison-radar-chart';
  canvas.style.width = '100%';
  canvas.style.height = '400px';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');

  // Extract categories and calculate average scores for each stock
  const categoryColors = {
    'Price Momentum': '#3b82f6',
    'Profitability': '#22c55e',
    'Cash Flow': '#eab308',
    'Growth': '#8b5cf6',
    'Relative Value': '#ec4899'
  };

  const labelsArray = [];
  const stock1DataPoints = [];
  const stock2DataPoints = [];
  const backgroundColors1 = [];
  const backgroundColors2 = [];
  const borderColors1 = [];
  const borderColors2 = [];

  // Process first stock
  const categories1 = stocks[0]?.categories || [];
  const catMap1 = {};
  categories1.forEach(cat => {
    const catName = cat.category;
    if (!catName || !cat.metrics || cat.metrics.length === 0) return;
    
    let totalScore = 0;
    let validMetrics = 0;
    
    for (const metric of cat.metrics) {
      if (metric.score !== null && metric.score !== undefined && !isNaN(metric.score)) {
        totalScore += metric.score;
        validMetrics++;
      }
    }

    if (validMetrics > 0) {
      catMap1[catName] = totalScore / validMetrics;
    }
  });

  // Process second stock
  const categories2 = stocks[1]?.categories || [];
  const catMap2 = {};
  categories2.forEach(cat => {
    const catName = cat.category;
    if (!catName || !cat.metrics || cat.metrics.length === 0) return;
    
    let totalScore = 0;
    let validMetrics = 0;
    
    for (const metric of cat.metrics) {
      if (metric.score !== null && metric.score !== undefined && !isNaN(metric.score)) {
        totalScore += metric.score;
        validMetrics++;
      }
    }

    if (validMetrics > 0) {
      catMap2[catName] = totalScore / validMetrics;
    }
  });

  // Merge categories from both stocks
  const allCategories = new Set([...Object.keys(catMap1), ...Object.keys(catMap2)]);
  
  for (const categoryName of allCategories) {
    labelsArray.push(categoryName);
    
    const score1 = catMap1[categoryName] || 0;
    const score2 = catMap2[categoryName] || 0;
    
    stock1DataPoints.push(score1);
    stock2DataPoints.push(score2);
    
    const categoryColor = categoryColors[categoryName] || '#64748b';
    backgroundColors1.push(categoryColor + '40');
    backgroundColors2.push(categoryColor + '40');
    borderColors1.push(categoryColor);
    borderColors2.push(categoryColor);
  }

  // If no valid data, return null
  if (labelsArray.length === 0) {
    console.warn('No valid data for comparison radar chart');
    return null;
  }

  // Create Chart.js radar chart with two datasets
  try {
    const Chart = window.Chart;
    if (!Chart) {
      console.error('Chart.js not loaded');
      return null;
    }

    return new Chart(ctx, {
      type: 'radar',
      data: {
        labels: labelsArray,
        datasets: [{
          label: labels[0],
          data: stock1DataPoints,
          backgroundColor: backgroundColors1,
          borderColor: borderColors1,
          borderWidth: 2,
          pointBackgroundColor: '#f8fafc',
          pointBorderColor: '#fff',
          pointBorderWidth: 2,
          pointRadius: 6,
          pointHoverRadius: 8,
          fill: true
        }, {
          label: labels[1],
          data: stock2DataPoints,
          backgroundColor: backgroundColors2,
          borderColor: borderColors2,
          borderDash: [5, 5], // Dashed line for second stock
          borderWidth: 2,
          pointBackgroundColor: '#f8fafc',
          pointBorderColor: '#fff',
          pointBorderWidth: 2,
          pointRadius: 6,
          pointHoverRadius: 8,
          fill: true
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'top',
            labels: {
              color: '#f8fafc'
            }
          },
          tooltip: {
            backgroundColor: '#1e293b',
            titleColor: '#f8fafc',
            bodyColor: '#f8fafc',
            borderColor: '#334155',
            borderWidth: 1,
            padding: 10,
            displayColors: true,
            callbacks: {
              label: (context) => {
                return `${context.dataset.label}: ${context.raw.toFixed(2)}`;
              }
            }
          }
        },
        scales: {
          r: {
            angleLines: {
              color: '#334155'
            },
            grid: {
              color: '#334155'
            },
            pointLabels: {
              color: '#94a3b8',
              font: {
                size: 11
              }
            },
            ticks: {
              display: true,
              backdropColor: 'transparent',
              color: '#94a3b8',
              stepSize: 1
            },
            min: 0,
            max: 5
          }
        }
      }
    });
  } catch (error) {
    console.error('Error creating comparison radar chart:', error);
    return null;
  }
}
```

**No other changes needed**. The existing `radarBarChart` function remains for single-stock view, and `topBottomPanels` is used for both single-stock and comparison views (with duplicate containers).

### 5. styles.css

**Changes**: Add comparison view styles to the existing CSS file.

```css
/* Comparison View Styles */
.comparison-section {
  margin-bottom: var(--spacing-xl);
  background-color: var(--bg-secondary);
  border-radius: 12px;
  padding: var(--spacing-xl);
  border: 1px solid var(--border-color);
}

.comparison-content {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing-xl);
}

.comparison-stock-column {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
}

/* Stock header in comparison view */
.comparison-stock-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--spacing-lg);
}

.comparison-stock-title {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--text-primary);
}

.comparison-stock-symbol {
  font-size: 1.25rem;
  color: var(--accent-blue);
  font-weight: 600;
}

/* Health section in comparison view */
.comparison-health-content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
}

.comparison-gauge-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: var(--spacing-lg);
  background-color: var(--bg-primary);
  border-radius: 8px;
}

/* Category cards in comparison view */
.comparison-category-cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--spacing-md);
}

/* Radar chart in comparison view */
.comparison-radar-section {
  background-color: var(--bg-primary);
  border-radius: 8px;
  padding: var(--spacing-md);
}

/* Top/Bottom panels in comparison view */
.comparison-top-bottom-container {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing-lg);
}

.comparison-top-bottom-panel {
  background-color: var(--bg-secondary);
  border-radius: 12px;
  padding: var(--spacing-lg);
  border: 1px solid var(--border-color);
}

.comparison-top-bottom-panel h3 {
  font-size: 1rem;
  color: var(--text-secondary);
  margin-bottom: var(--spacing-md);
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

/* Metric cards in comparison view */
.comparison-metric-card {
  background-color: var(--bg-primary);
  border-radius: 8px;
  padding: var(--spacing-lg);
  border: 1px solid var(--border-color);
}

.comparison-metric-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--spacing-md);
}

.comparison-metric-title {
  font-size: 0.875rem;
  color: var(--text-secondary);
}

.comparison-metric-value {
  font-size: 1.25rem;
  font-weight: 700;
  font-family: var(--font-mono);
  color: var(--text-primary);
}

.comparison-metric-value.great { color: var(--accent-green); }
.comparison-metric-value.good { color: #22c55e; }
.comparison-metric-value.fair { color: var(--accent-yellow); }
.comparison-metric-value.weak { color: var(--accent-red-light); }
.comparison-metric-value.poor { color: var(--accent-red); }

/* Responsive Comparison View */
@media (max-width: 768px) {
  .comparison-content {
    grid-template-columns: 1fr;
  }
  
  .comparison-top-bottom-container {
    grid-template-columns: 1fr;
  }
  
  .side-by-side-comparison {
    grid-template-columns: 1fr;
  }
}
```

## Error Handling

### Comparison View Specific Errors

1. **Missing stock data**
   - **Condition**: Stock file doesn't exist or fails to parse
   - **Recoverable**: Yes
   - **Caller receives**: `null` from `loadStockData`
   - **Logging**: `console.error` with stock symbol
   - **User feedback**: Error panel shows message

2. **Chart.js not loaded**
   - **Condition**: Chart.js CDN fails to load
   - **Recoverable**: Yes (fallback to text-only display)
   - **Caller receives**: `null` from chart functions
   - **Logging**: `console.error('Chart.js not loaded')`
   - **User feedback**: Empty chart container with warning

3. **Invalid stock data structure**
   - **Condition**: JSON doesn't match expected schema
   - **Recoverable**: Partial (loads available data, logs errors)
   - **Caller receives**: Partial stock data
   - **Logging**: `console.error` with validation errors
   - **User feedback**: Valid data still displays, invalid sections show "n/a"

### Existing Error Handling Preserved

All existing error handling in `dashboard.js` remains unchanged for comparison view:

- Loading errors show error panel
- Invalid symbols show dropdown error
- Network failures retry on user action
- Validation warnings log to console but don't block rendering

## Input Validation

### Comparison View Inputs

1. **Stock symbols (required)**
   - Type: string
   - Required: Yes
   - Validation: Must exist in `data/index.json`
   - Failure behavior: Load fails, error shown in panel

2. **Comparison mode flag (required)**
   - Type: boolean
   - Required: Yes
   - Default: `false`
   - Validation: Must be `true` or `false`

3. **Category data (optional)**
   - Type: array of objects
   - Required: No
   - Default: empty array
   - Validation: If present, must have `category` and `metrics` properties

## Invariants and Enforcement

1. **Exactly two stocks in comparison mode**
   - **Layer**: Dashboard class
   - **Enforced at**: `toggleComparisonMode()`, `loadComparisonData()`
   - **Why**: Comparison view is designed for two-stock comparison only

2. **Category scores must be 0-5**
   - **Layer**: render.js (existing `renderCategoryCard` function)
   - **Enforced at**: Rendering time via `Math.max(0, Math.min(5, score))`
   - **Why**: Score scale is domain requirement

3. **Chart datasets must have matching labels**
   - **Layer**: charts.js (`renderComparisonRadarChart`)
   - **Enforced at**: Chart creation
   - **Why**: Chart.js requires consistent label structure for multi-dataset charts

## Testability

### Unit Testing

1. **renderComparisonRadarChart**
   - Test with valid 2-stock data
   - Test with empty categories
   - Test with null/undefined inputs
   - Verify Chart.js called with correct datasets

2. **Dashboard toggle methods**
   - Test `toggleComparisonMode()` sets correct state
   - Test `showComparisonView()` shows comparison section
   - Test `hideComparisonView()` shows single-stock section

3. **Helper methods**
   - `getStockData()` returns correct stock
   - `flattenMetrics()` merges all metrics correctly

### Integration Testing

1. **End-to-end comparison flow**
   - Load dashboard
   - Click compare button
   - Verify both stocks display side-by-side
   - Verify radar chart shows both stocks
   - Verify toggle back to single view

2. **Responsive behavior**
   - View on mobile (max-width: 768px)
   - Verify comparison view stacks vertically

## Edge Cases

1. **Only one stock loaded**
   - **Behavior**: Don't show comparison view; log warning
   - **Code**: Check `getStockSymbols().length >= 2` before enabling comparison

2. **Stocks have different categories**
   - **Behavior**: Show union of all categories; missing values render as 0
   - **Code**: Merge categories with `Set` before processing

3. **Chart.js fails to initialize**
   - **Behavior**: Return `null`, container shows empty state
   - **Code**: Wrap chart creation in try/catch, return null on error

4. **Very long category names**
   - **Behavior**: Chart.js auto-wraps text
   - **Code**: None needed; handled by Chart.js

## Security Considerations

1. **XSS prevention**
   - All user data (stock symbols) rendered via textContent, not innerHTML
   - Chart.js handles data binding safely

2. **Input sanitization**
   - Stock symbols validated against `index.json` before loading
   - Category names normalized via existing `normalizeCategoryName()`

3. **Data integrity**
   - Validation logic ensures data matches expected schema
   - Invalid data logged but doesn't crash application

## Future Enhancements (Out of Scope)

1. **More than two stocks**: Could extend to N-stock comparison with scrolling
2. **Difference metrics**: Add delta column showing score differences
3. **Export comparison**: Download comparison as CSV/PDF
4. **Interactive filtering**: Filter categories/metrics to show only desired items
5. **History comparison**: Compare stocks across time periods

## Summary

This design adds a side-by-side stock comparison view to the dashboard by:

1. Creating comparison-specific HTML structure
2. Adding toggle mechanism to switch between single and comparison views
3. Extending chart functions to render dual-stock radar charts
4. Adding responsive CSS styles for comparison layout
5. Reusing existing rendering functions for health sections and metrics

The implementation is minimal, non-breaking, and follows existing code patterns.