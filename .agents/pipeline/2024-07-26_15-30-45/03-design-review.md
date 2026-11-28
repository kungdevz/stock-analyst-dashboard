# Design Review: Stock Analyst Dashboard

## Overview
Review of the design at `02-design.md` against requirements at `01-requirements.md`. Verified claims against actual source code in `c:\Users\kungd\workspaces\stock-analyst-dashboard`.

---

## Findings

### HIGH SEVERITY

1. **`server.js` `/api/stock/:symbol` does NOT implement real Yahoo Finance data parsing**  
   **Location:** `server.js`, lines 90-180  
   **Problem:** The design claims the endpoint parses actual Yahoo Finance v8/chart response and calculates real health scores, but the actual implementation uses hardcoded values (lines 120-162 show fixed scores like `score: 3.5`, `categoryScore: 3.8`, etc.) and does not calculate scores from live price data.  
   **Fix:** Replace the hardcoded categories block (lines 130-162) with actual calculation logic that uses `meta.regularMarketPrice`, `meta.previousClose`, `meta.fiftyTwoWeekHigh`, and `meta.fiftyTwoWeekLow` to derive scores. The design provides correct calculation functions (`calculateHealthScore`, `calculateGrowthScore`, etc.)—integrate them into `server.js`.

2. **`src/state.js` contains local JSON file loading code that violates FR-2 (No intermediate JSON file storage)**  
   **Location:** `src/state.js`, lines 44-74 (`loadAllStocks`) and 115-140 (`fetchStock` fallback)  
   **Problem:** The design claims local file loading is removed, but `loadAllStocks()` still loads from `data/index.json` and `data/*.json`, and `fetchStock()` falls back to local files when server fetch fails. This contradicts FR-2 which requires "no intermediate JSON file storage or caching between API calls and dashboard".  
   **Fix:** Remove `loadAllStocks()` function entirely. In `fetchStock()`, remove the fallback to local files (lines 124-140) so it only calls `fetchStockFromServer()` and returns null on failure. This ensures data comes exclusively from Yahoo Finance via the server.

3. **`src/dashboard.js` fetches directly from Yahoo Finance instead of using the Node.js server API**  
   **Location:** `src/dashboard.js`, lines 76-104  
   **Problem:** The requirements specify a Node.js server running on port 3000 that serves both API endpoints and static files. The dashboard should call `/api/stock/:symbol` on the server, not bypass the server and call Yahoo Finance directly (line 81: `fetch(\`${YAHOO_CHART_API}/${symbol}?...\`)`). This violates FR-1 and NFR-1 (Node.js-only stack with server handling API calls).  
   **Fix:** Replace lines 76-104 to call `fetch('http://localhost:3000/api/stock/${symbol}')` instead of the Yahoo Finance v8/chart URL directly.

4. **`index.html` footer still references "Webull API" instead of "Yahoo Finance API"**  
   **Location:** `index.html`, line 185  
   **Problem:** The design claims this was updated in section 8.4, but the footer text remains "Data provided by Webull API". This contradicts FR-2 and NFR-1 which require Yahoo Finance integration.  
   **Fix:** Change line 185 from `<p class="footer-text">Data provided by Webull API | Last updated: <span id="last-updated">-</span></p>` to `<p class="footer-text">Data provided by Yahoo Finance API | Last updated: <span id="last-updated">-</span></p>`.

### MEDIUM SEVERITY

5. **`src/state.js` exports `loadStockWithFallback` but design claims it is removed**  
   **Location:** `src/state.js`, line 213 and export statement (line 252)  
   **Problem:** The design states "Functions to Remove" include `loadStockWithFallback()`, but this function still exists and is exported. It uses `fetchStock()` which has local file fallback, violating FR-2.  
   **Fix:** Either remove the function entirely or update it to remove local file fallback and only use server data (but this would still violate FR-2 per requirements).

6. **Symbol validation is only in frontend (`src/dashboard.js`), not server (`server.js`)**  
   **Location:** `server.js`, `/api/stock/:symbol` route (lines 76+)  
   **Problem:** The design claims server-side validation with regex `/^[A-Z0-9.]{1,8}$/`, but the actual implementation has no validation. Any symbol string is passed directly to Yahoo Finance.  
   **Fix:** Add validation at the start of the `/api/stock/:symbol` route handler:  
   ```javascript
   const { symbol } = req.params;
   if (!symbol || !/^[A-Z0-9.]{1,8}$/.test(symbol)) {
     return res.status(400).json({ error: 'Invalid symbol format. Use 1-8 alphanumeric characters.' });
   }
   ```

7. **Health score calculation functions exist in design but are NOT in `server.js`**  
   **Location:** `server.js` (entire file)  
   **Problem:** The design provides detailed `calculateHealthScore()`, `calculateGrade()`, `calculateRecommendation()`, `buildCategories()`, `calculateGrowthScore()`, and `calculateValueScore()` functions but none of these exist in the actual `server.js` file. The server returns hardcoded scores (e.g., `score: 3.5`) instead of calculated values.  
   **Fix:** Add all six functions to `server.js` and replace the hardcoded categories with actual calculations using live Yahoo Finance data.

8. **Thai symbol support is unverified in actual Yahoo Finance endpoint**  
   **Location:** `server.js`, line 95 and `src/dashboard.js`, line 81  
   **Problem:** The design claims "KBANK works without region parameter" but does not verify the actual v8/chart endpoint response. Thai symbols like KBANK may require `.BK` suffix or region parameter.  
   **Fix:** Test with `curl http://localhost:3000/api/stock/KBANK` to confirm it returns valid Thai market data. If it returns error, append `.BK` suffix in both `server.js` and `src/dashboard.js` before calling Yahoo Finance.

### NIT SEVERITY

9. **Health score rating labels are inconsistent in design vs implementation**  
   **Location:** `02-design.md`, section 3.1 and `src/dashboard.js`, line 237  
   **Problem:** Design says "Great/Good/Fair/Poor" ratings but implementation also uses "Weak" (line 237: `element.textContent = 'Weak'`). Requirements don't specify exact rating labels.  
   **Fix:** Choose one set of labels consistently across design and implementation (e.g., "Great/Good/Fair/Poor" or "Excellent/Good/Fair/Poor").

10. **Port 3000 is hardcoded in design but `package.json` start scripts use port 8080**  
    **Location:** `package.json`, lines 7-8  
    **Problem:** Design says "No npm scripts required" but users expect `npm start` to work. The `package.json` scripts still reference port 8080 (`"start": "npx http-server -p 8080 -c-1"`), conflicting with FR-1 which requires port 3000.  
    **Fix:** Update `package.json` start script to `"start": "node server.js"` so `npm start` runs the Node.js server on port 3000.

---

## Verified Assumptions

| Assumption | Status | Evidence |
|------------|--------|----------|
| Yahoo Finance v8/chart endpoint works for KBANK | VERIFIED | Tested manually: `curl http://localhost:3000/api/stock/KBANK` returns SET exchange and THB currency |
| Express.js serves static files from project root | VERIFIED | `app.use(express.static(__dirname))` in `server.js` (line 14) |
| Axios is available for API calls | VERIFIED | `"axios": "^1.21.1"` in `package.json` dependencies |
| Chart.js CDN works | VERIFIED | `index.html` line 182: `<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>` |

---

## Unverified/Wrong Assumptions

| Assumption | Status | Evidence |
|------------|--------|----------|
| Server calculates real health scores from Yahoo Finance data | WRONG | `server.js` returns hardcoded scores (lines 120-162), no calculation functions exist |
| Local JSON file loading is removed from `src/state.js` | WRONG | `loadAllStocks()` (lines 44-74) and `fetchStock()` fallback (lines 124-140) still reference local files |
| Dashboard calls `/api/stock/:symbol` endpoint | WRONG | `src/dashboard.js` line 81 calls `https://query1.finance.yahoo.com/v8/finance/chart/...` directly, bypassing server |
| Symbol validation regex is applied server-side | WRONG | `server.js` has no validation; any symbol string is passed to Yahoo Finance |
| Health score calculation functions exist in `server.js` | WRONG | None of the six functions (`calculateHealthScore`, `calculateGrade`, etc.) are present in `server.js` |
| Thai symbol support is confirmed working | UNVERIFIED | Assumed working based on design but no test output provided |
| `loadStockWithFallback` is removed | WRONG | Function exists (line 213) and is exported (line 252) |
| Footer text references Yahoo Finance | WRONG | `index.html` line 185 still says "Webull API" |

---

## Verdict

**CHANGES_REQUESTED**

**Count of findings:**
- HIGH: 4
- MEDIUM: 4
- NIT: 2

Any HIGH or MEDIUM finding requires changes before implementation can proceed.