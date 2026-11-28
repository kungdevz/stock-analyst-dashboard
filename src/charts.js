// Chart utilities for stock analyst dashboard

/**
 * Creates a radar/bar chart showing average score per category using Chart.js
 * @param {Object} data - Stock data with categories
 * @param {string} containerId - ID of container element (optional, default: 'radar-bar-chart')
 * @returns {Chart|null} - Chart instance or null
 */
function radarBarChart(data, containerId = 'radar-bar-chart') {
  const container = document.getElementById(containerId);
  if (!container) {
    console.error(`Container with ID "${containerId}" not found`);
    return null;
  }

  // Clear container and add canvas
  container.innerHTML = '';
  
  const canvas = document.createElement('canvas');
  canvas.id = 'radar-bar-chart-canvas';
  canvas.style.width = '100%';
  canvas.style.height = '400px';
  container.appendChild(canvas);

  const ctx = canvas.getContext('2d');

  // Extract categories and calculate average scores (skip nulls)
  const categories = data?.categories || [];
  
  const labels = [];
  const dataPoints = [];
  const backgroundColors = [];
  const borderColors = [];

  const categoryColors = {
    'Price Momentum': '#3b82f6',
    'Profitability': '#22c55e',
    'Cash Flow': '#eab308',
    'Growth': '#8b5cf6',
    'Relative Value': '#ec4899'
  };

  for (const category of categories) {
    if (!category.category || !category.metrics || category.metrics.length === 0) {
      continue;
    }

    // Calculate average score for this category (skip null/undefined)
    let totalScore = 0;
    let validMetrics = 0;
    
    for (const metric of category.metrics) {
      if (metric.score !== null && metric.score !== undefined && !isNaN(metric.score)) {
        totalScore += metric.score;
        validMetrics++;
      }
    }

    if (validMetrics > 0) {
      const avgScore = totalScore / validMetrics;
      labels.push(category.category);
      dataPoints.push(avgScore);
      
      const categoryColor = categoryColors[category.category] || '#64748b';
      backgroundColors.push(categoryColor + '40');
      borderColors.push(categoryColor);
    }
  }

  // If no valid data, return null
  if (dataPoints.length === 0) {
    console.warn('No valid data for radar/bar chart');
    return null;
  }

  // Create Chart.js radar chart
  try {
    const Chart = window.Chart;
    if (!Chart) {
      console.error('Chart.js not loaded');
      return null;
    }

    return new Chart(ctx, {
      type: 'radar',
      data: {
        labels: labels,
        datasets: [{
          label: 'Average Category Score',
          data: dataPoints,
          backgroundColor: backgroundColors,
          borderColor: borderColors,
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
            display: false
          },
          tooltip: {
            backgroundColor: '#1e293b',
            titleColor: '#f8fafc',
            bodyColor: '#f8fafc',
            borderColor: '#334155',
            borderWidth: 1,
            padding: 10,
            displayColors: false,
            callbacks: {
              label: (context) => {
                return `Average Score: ${context.raw.toFixed(2)}`;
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
                size: 12
              }
            },
            ticks: {
              display: false,
              backdropColor: 'transparent'
            },
            min: 0,
            max: 5
          }
        }
      }
    });
  } catch (error) {
    console.error('Error creating radar/bar chart:', error);
    return null;
  }
}

/**
 * Renders top-N metrics by score (descending) and bottom-N metrics by score (ascending)
 * @param {Object} containerOrMetrics - Container element, HTML string ID, or metrics array
 * @param {Array} [metrics] - Array of metric objects (required if container is not element)
 * @param {number} [topN=5] - Number of top metrics to show
 * @param {Object} [options] - Additional options
 * @returns {string} - HTML string for the panels
 */
function topBottomPanels(containerOrMetrics, metrics, topN = 5, options = {}) {
  // Parse parameters - handle multiple calling conventions
  let container, topMetrics, bottomMetrics, allMetrics, catalog;
  
  if (typeof containerOrMetrics === 'string' || (containerOrMetrics && containerOrMetrics.nodeType)) {
    // First param is container (element or ID)
    container = typeof containerOrMetrics === 'string' 
      ? document.getElementById(containerOrMetrics) 
      : containerOrMetrics;
    metrics = metrics;
    catalog = options.catalog;
  } else {
    // First param is metrics array (backwards compatibility)
    allMetrics = containerOrMetrics;
    container = typeof metrics === 'string' ? document.getElementById(metrics) : metrics;
    catalog = topN;
  }

  // Default values
  topN = topN || 5;
  
  if (!allMetrics) {
    allMetrics = metrics || [];
  }

  // Filter metrics with valid scores (skip null/undefined)
  const validMetrics = allMetrics.filter(m => 
    m.score !== null && 
    m.score !== undefined && 
    !isNaN(m.score)
  );

  if (validMetrics.length === 0) {
    const emptyHTML = `
      <div class="empty-panel" style="
        padding: 2rem;
        text-align: center;
        color: var(--text-muted);
      ">
        <p>No metrics with valid scores</p>
      </div>
    `;
    if (container) container.innerHTML = emptyHTML;
    return emptyHTML;
  }

  // Sort by score descending
  const sortedMetrics = [...validMetrics].sort((a, b) => b.score - a.score);
  
  // Top-N (descending)
  topMetrics = sortedMetrics.slice(0, topN);
  
  // Bottom-N (ascending)
  bottomMetrics = sortedMetrics.slice(-topN).reverse();

  // Get metric catalog lookup
  const catalogLookup = {};
  if (catalog && catalog.categories) {
    catalog.categories.forEach(cat => {
      if (cat.metrics) {
        cat.metrics.forEach(m => { catalogLookup[m.key] = m; });
      }
    });
  }

  // Helper to format value
  function formatValue(metric) {
    const { value, unit } = metric;
    
    if (unit === '%') return `${(value * 100).toFixed(1)}%`;
    if (unit === '$') return `$${value.toFixed(2)}`;
    if (unit === 'x') return `${value.toFixed(2)}x`;
    if (unit === 'ratio') return `${value.toFixed(2)}`;
    if (unit === 'days') return `${value.toFixed(0)} days`;
    return value.toString();
  }

  // Helper to get metric name
  function getMetricName(key) {
    const metric = catalogLookup[key];
    if (metric && metric.name) return metric.name;
    return key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  // Helper to get score color
  function getScoreColor(score) {
    if (score >= 4) return '#16a34a';
    if (score >= 3) return '#22c55e';
    if (score >= 2) return '#eab308';
    if (score >= 1) return '#f97316';
    return '#ef4444';
  }

  // Generate top-N HTML
  const topHTML = topMetrics.map((metric, index) => {
    const name = getMetricName(metric.key);
    const value = formatValue(metric);
    const score = metric.score;
    const scoreColor = getScoreColor(score);
    
    return `
      <div class="metric-item" style="
        background-color: var(--bg-primary);
        border-radius: 8px;
        padding: 1rem;
        border-left: 3px solid ${scoreColor};
      ">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
          <span style="color: var(--accent-green); font-size: 1rem;">▲ #${index + 1}</span>
          <span style="color: ${scoreColor}; font-weight: 700; font-family: var(--font-mono);">${score.toFixed(1)}/5</span>
        </div>
        <div style="color: var(--text-primary); font-size: 0.875rem;">${name}</div>
        <div style="color: var(--text-secondary); font-size: 0.75rem;">${value}</div>
      </div>
    `;
  }).join('');

  // Generate bottom-N HTML
  const bottomHTML = bottomMetrics.map((metric, index) => {
    const name = getMetricName(metric.key);
    const value = formatValue(metric);
    const score = metric.score;
    const scoreColor = getScoreColor(score);
    
    return `
      <div class="metric-item" style="
        background-color: var(--bg-primary);
        border-radius: 8px;
        padding: 1rem;
        border-left: 3px solid ${scoreColor};
      ">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
          <span style="color: var(--accent-red); font-size: 1rem;">▼ #${bottomMetrics.length - index}</span>
          <span style="color: ${scoreColor}; font-weight: 700; font-family: var(--font-mono);">${score.toFixed(1)}/5</span>
        </div>
        <div style="color: var(--text-primary); font-size: 0.875rem;">${name}</div>
        <div style="color: var(--text-secondary); font-size: 0.75rem;">${value}</div>
      </div>
    `;
  }).join('');

  const html = `
    <section class="top-bottom-section" style="
      margin-top: 1.5rem;
      padding: 1rem;
      background-color: var(--bg-secondary);
      border-radius: 12px;
      border: 1px solid var(--border-color);
    ">
      <h3 style="margin: 0 0 1rem 0; font-size: 1rem; color: var(--text-secondary);">Metric Rankings</h3>
      
      <div class="panels-container" style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem;">
        <div class="top-panel" style="
          background-color: var(--bg-primary);
          border-radius: 8px;
          padding: 1rem;
          border: 1px solid rgba(22, 163, 74, 0.3);
        ">
          <h4 style="margin: 0 0 1rem 0; font-size: 0.875rem; color: var(--text-secondary);">Top ${topMetrics.length} (Descending)</h4>
          ${topHTML}
        </div>
        
        <div class="bottom-panel" style="
          background-color: var(--bg-primary);
          border-radius: 8px;
          padding: 1rem;
          border: 1px solid rgba(239, 68, 68, 0.3);
        ">
          <h4 style="margin: 0 0 1rem 0; font-size: 0.875rem; color: var(--text-secondary);">Bottom ${bottomMetrics.length} (Ascending)</h4>
          ${bottomHTML}
        </div>
      </div>
    </section>
  `;

  if (container) {
    container.innerHTML = html;
  }

  return html;
}

export {
  radarBarChart,
  topBottomPanels
};