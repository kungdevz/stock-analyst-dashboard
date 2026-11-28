# Requirements Document: Stock Analyst Dashboard with Live Yahoo Finance Data

## Summary

Build a Node.js-only stock analyst dashboard that fetches live data directly from Yahoo Finance API (not from temporary JSON files) and displays 5 health metrics in real-time. The system requires a Node.js server running on port 3000 that serves both the API endpoints and static HTML/CSS/JS files. The dashboard must work with a stock symbol input (e.g., KBANK for Kasikornbank) and display live market data without intermediate file storage. When data is unavailable, the dashboard must show N/A values gracefully rather than failing.

## Functional Requirements

### FR-1: Server Configuration
- The Node.js server must listen on port 3000 (not 8080)
- The server must serve static files (HTML, CSS, JS) from the project root directory
- All stack components must be Node.js-based; no Python or other languages

### FR-2: Yahoo Finance API Integration
- Fetch live stock data directly from Yahoo Finance API (query1.finance.yahoo.com)
- No intermediate JSON file storage or caching between API calls and dashboard
- Each dashboard request must trigger a fresh API call to Yahoo Finance
- API client must handle HTTP errors with appropriate status codes

### FR-3: Dashboard Display
- Display exactly 5 health metrics on the dashboard:
  1. Health Score (0-5 scale)
  2. Overall Grade (A/B/C/D/F)
  3. Recommendation (Buy/Hold/Sell)
  4. Growth Score (0-5 scale)
  5. Value Score (0-5 scale)
- Metrics must be calculated from live Yahoo Finance data
- When live data is unavailable, display N/A values instead of failing

### FR-4: Symbol Input
- User can enter a stock symbol (e.g., KBANK, TSLA, AAPL)
- Dashboard must handle both domestic (TH) and international symbols
- Input validation: max 8 characters, alphanumeric only

### FR-5: Error Handling
- Display user-friendly error messages when API calls fail
- Provide retry mechanism without page refresh
- Continue rendering dashboard layout even when data is unavailable

## Non-Functional Requirements

### NFR-1: Technology Stack
- Server: Node.js with Express
- API Client: Axios for Yahoo Finance API calls
- Frontend: Vanilla JavaScript with Chart.js for visualization
- All dependencies must be listed in package.json
- No external build tools required; plain HTML/CSS/JS

### NFR-2: Performance
- Dashboard must load within 5 seconds for typical stock symbols
- Server must handle at least 10 concurrent users
- API timeout: 15 seconds maximum

### NFR-3: Reliability
- All API calls must have proper error handling and timeout mechanisms
- Dashboard must display meaningful error messages when data is unavailable
- Graceful degradation: show N/A values when live data is unavailable

## Acceptance Criteria

### AC-1: Server Runs on Port 3000
1. Execute `node server.js` from the project directory
2. Verify the server logs "Stock Data Server running on http://localhost:3000"
3. Navigate to http://localhost:3000 in a browser
4. Verify the dashboard HTML is served correctly

### AC-2: Yahoo Finance API Returns Live Data
1. Enter "KBANK" in the symbol input field
2. Click "Load" button
3. Verify the response from `/api/stock/KBANK` contains live market data
4. Verify price fields (current, change, percent change) are non-null
5. Verify the lastUpdated field reflects the current timestamp

### AC-3: Dashboard Displays 5 Health Metrics
1. After loading KBANK data, verify the following 5 metrics are displayed:
   - Health Score value (e.g., "4.5 / 5")
   - Overall Grade value (e.g., "A")
   - Recommendation value (e.g., "Buy")
   - Growth Score value (e.g., "3.2 / 5")
   - Value Score value (e.g., "3.8 / 5")
2. Verify each metric shows a rating (Great/Good/Fair/Poor)

### AC-4: No JSON Temporary Files Used
1. Verify the server fetches data directly from Yahoo Finance API on each request
2. Verify the `/api/stock/:symbol` endpoint makes a live HTTP request, not file read
3. Confirm the index.json and data/*.json files are not used for real-time data

### AC-5: N/A Values for Missing Data
1. Enter an invalid stock symbol (e.g., "INVALID")
2. Verify the dashboard does not crash
3. Verify health metrics display "N/A" or "—" instead of failing
4. Verify error message is displayed in a non-modal overlay

### AC-6: Cross-Origin Requests Work
1. Verify the server includes CORS headers for all API responses
2. Verify browser developer tools show no CORS errors when loading dashboard
3. Verify the axios requests to Yahoo Finance include proper headers

## Out of Scope

1. User authentication or session management
2. Portfolio tracking or trade execution
3. Historical data visualization (charts beyond current metrics)
4. Multiple stock comparison functionality
5. Export to CSV/PDF features
6. Real-time price updates via WebSocket
7. Custom symbol lookup or autocomplete

---

**Assumptions:**
1. Yahoo Finance API endpoints remain accessible without authentication for basic quote data
2. Stock symbols like KBANK are valid for the Thai market (may require region parameter adjustment)
3. The server can reach Yahoo Finance from the host network
4. Chart.js CDN is accessible from the dashboard environment

**Notes:**
- The current `server.js` implementation fetches from Yahoo Finance but the dashboard's `state.js` is still referencing local JSON files
- The `package.json` scripts use port 8080 but requirements specify port 3000
- The `index.html` footer still references "Webull API" but should reference "Yahoo Finance"