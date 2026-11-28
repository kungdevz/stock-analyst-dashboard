# Dashboard Comparison Implementation Investigation

## Summary

The stock analyst dashboard has a solid foundation for displaying both TSLA and UNKNOWN2 stocks side-by-side. The data model supports comparison with both stocks having identical category structures with metrics containing value, percentile, and score fields. The current implementation loads both stocks into `selectedStocks` array but only renders one at a time. To implement side-by-side display, rendering logic needs enhancement to show parallel layouts with comparison charts.

## Evidence

### Current Architecture

**File Structure:**
- `index.html`: Main dashboard shell with stock selector dropdown (lines 13-16)
- `src/dashboard.js`: Main application logic with `selectedStocks` array (line 28)
- `src/render.js`: UI rendering with `renderGauge()`, `renderCategoryCard()`, `renderHealthSection()`, `renderDetailTable()`
- `src/charts.js`: Chart.js wrappers with `radarBarChart()`, `topBottomPanels()`
- `src/state.js`: Data loading with `loadAllStocks()` returning array of all stocks
- `data/TSLA.json`: Complete stock data with 3 categories (Price Momentum, Profitability, Cash Flow)
- `data/UNKNOWN2.json`: Complete stock data with 2 categories (Growth, Relative Value)

### Data Model

Both stock files follow the same schema:
```json
{
  "symbol": "TSLA",
  "price": {
    "current": 245.67,
    "marketCap": 775000000000,
    "volume": 52000000
  },
  "overallHealth": {
    "score": 3.2,
    "grade": "B",
    "rating": "Buy"
  },
  "categories": [
    {
      "category": "Price Momentum",
      "categoryScore": 4,
      "metrics": [
        {
          "key": "momentum_1m",
          "value": 5.2,
          "percentile": 78,
          "score": 4,
          "unit": "%"
        }
      ]
    }
  ]
}
```

### Current Implementation Status

**In `dashboard.js` lines 28-36:**
```javascript
this.selectedStocks = [];
this.charts = {};
this.comparisonMode = false;

// Load both stocks for side-by-side comparison by default
const symbols = getStockSymbols();
if (symbols.length >= 2) {
  this.selectedStocks = [symbols[0], symbols[1]];
  await this.loadStockData(symbols[0]);
  await this.loadStockData(symbols[1]);
}
```

The infrastructure loads both stocks but the UI still shows only one stock at a time because:
1. `loadStockData()` (line 129) updates display with single stock data
2. `updateStockDisplay()` (line 178) renders single stock overview
3. `updateCharts()` (line 154) creates charts for single stock
4. Health section renders single stock via `renderHealthSection()`

### Required Enhancements

**New Functions Needed:**
1. `renderComparisonOverview(stock1, stock2)` - side-by-side price/overview display
2. `renderComparisonHealthSection(stock1, stock2)` - dual gauge chart with comparison
3. `renderComparisonCategoryCards()` - side-by-side category score cards
4. `renderComparisonChart()` - grouped bar chart showing both stocks per category
5. Updated `renderDetailTable()` to accept `compareStock` parameter for side-by-side metric display

**Chart Enhancements:**
- Current `radarBarChart()` shows single stock per category (charts.js line 56)
- Need grouped bar chart showing both stocks side-by-side per category
- Radar chart should overlay both stocks for visual comparison

## Conclusions

The dashboard has a complete data foundation for comparison:
- Both TSLA and UNKNOWN2 stocks loaded and validated
- Categories map to same domains (Price Momentum, Profitability, Cash Flow, Growth, Relative Value)
- Metrics have value, percentile, and score for direct comparison

**Implementation Priority:**
1. Add comparison rendering functions in `render.js`
2. Update `charts.js` with comparison chart types
3. Modify `dashboard.js` to toggle comparison mode
4. Add comparison CSS to `styles.css`
5. Update `index.html` with comparison UI controls

The work can proceed by extending existing functions rather than rewriting. The side-by-side comparison feature is achievable with minimal architectural changes.

## Recommendations

1. **Immediate**: Create comparison rendering functions in `render.js` following existing patterns
2. **Medium**: Add grouped bar chart support in `charts.js` using Chart.js dataset grouping
3. **UI Enhancement**: Add comparison toggle button (already exists as `compare-btn` in index.html line 26)
4. **Testing**: Verify both stocks render correctly when comparison mode is enabled
5. **Responsive**: Ensure comparison layout works on mobile devices

The existing codebase provides all necessary utilities - comparison implementation requires adding parallel rendering logic rather than new infrastructure.