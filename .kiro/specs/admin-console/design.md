# Design Document

## Overview

The Admin Console adds a new static page, `admin.html`, and a set of routes under `/api/admin/*`, all guarded by the existing `ADMIN` route map in `lib/auth.js`. No new table is created. Capture status moves from being purely transient (a return value from `npm run capture`) to two durable Cache_Table records (`capture:runs`, `capture:progress`) written by a new shared module, `lib/capture-job.js`, which the CLI, the Server, and (later) the Lambda all call. A small in-process `lib/jobs.js` module replaces the `backtestRunning` boolean in `lib/api.js` and also tracks the Capture while it runs in the current process.

The page is plain JavaScript with no build step, following the pattern already used by `src/auth.js`, `src/dashboard.js`, and `src/backtest.js`: hand-built DOM, `textContent` for every server-supplied string, `fetch` with `credentials: 'same-origin'`.

## Architecture

```mermaid
flowchart TB
    subgraph Browser
        AdminPage["admin.html + src/admin.js"]
        AdminUsers["src/admin-users.js"]
        Dashboard["index.html + src/auth.js (account menu)"]
    end

    subgraph Server_Process["server.js (Express, port 3000/3100)"]
        AuthMod["lib/auth.js — ADMIN route map (adminRoutes option)"]
        Jobs["lib/jobs.js — Job_Registry (capture, backtest)"]
        CaptureJob["lib/capture-job.js"]
        ApiMod["lib/api.js — checkBacktest/startBacktest"]
    end

    subgraph Lambda_Process["lambda/handler.js"]
        AuthModL["lib/auth.js (same module, adminRoutes read-only set)"]
    end

    subgraph CLI["scripts/capture.mjs"]
        CaptureJobCli["lib/capture-job.js"]
    end

    Store["lib/store.js — Cache_Table, Periods_Table, users, sessions, backtests"]
    Cognito["Amazon Cognito"]
    Yahoo["Yahoo Finance"]

    AdminPage -->|fetch /api/admin/*| AuthMod
    AdminUsers -->|fetch /api/admin/users*| AuthMod
    Dashboard -->|Admin link| AdminPage

    AuthMod --> Jobs
    AuthMod --> CaptureJob
    AuthMod --> Store
    AuthMod --> Cognito
    AuthMod -->|health check| Yahoo

    CaptureJob --> Store
    CaptureJobCli --> Store
    ApiMod --> Jobs

    AuthModL -->|GET routes only| Store
    AuthModL -->|GET routes only| Cognito
```

Both the Express server and the Lambda handler call into the same `lib/auth.js` module. The Admin_API routes are registered in the `ADMIN` map exactly like `/api/admin/users*` today, so the 401/403 logic, the Origin_Check, and the 500 fallback in `handle()` apply to them automatically with no new code path.

## Components and Interfaces

### 1. `lib/auth.js` — `adminRoutes` option on `createAuth` (Requirements 1, 10, 13)

`createAuth({ store, config, logger, clients, adminRoutes })`. `adminRoutes` is an optional object shaped exactly like the existing `ADMIN` map (`'METHOD /path': handler(req, s)`), supplied by the caller (`server.js`, `lambda/handler.js`, or a test). `createAuth` merges it into the built-in `ADMIN` map:

```js
const ADMIN = { ...builtInAdminRoutes, ...(adminRoutes || {}) };
```

This keeps `/api/admin/users*` defined inside `lib/auth.js` (Requirement 10.6: unchanged), while the new routes are defined by their owning module and wired in by the caller — `lib/auth.js` itself does not need to know about `lib/capture-job.js`, `lib/jobs.js`, or `lib/tracked.js`. Every handler receives `(req, s)` where `s` is the loaded session (`s.email`, `s.isAdmin`), same as today's admin handlers.

Each handler returns `{ status, body }` using the same `ok()`/`err()` helpers already in the module (exported for this purpose, or re-implemented identically by the caller — the design re-exports them as `okResult`/`errResult` to avoid duplication: see "Error Handling").

The `owns(path)` predicate already matches `/api/admin/*`, so no change is needed there. The unsafe-method Origin_Check in `handle()` already runs before any `ADMIN` handler, satisfying Requirement 13.3.

### 2. `lib/capture-job.js` — shared capture setup (Requirements 5, 11, 12)

```js
function createCaptureJob({ store, logger = console }) {
  return {
    async trackedList({ withSources = false } = {}) { ... },
    async run({ source, startedBy, onProgress, timeBudgetMs } = {}) { ... }
  };
}
module.exports = { createCaptureJob, RUNS_KEY, PROGRESS_KEY, PROGRESS_TTL_SECONDS, HEARTBEAT_STALE_MS };
```

- `trackedList({ withSources })` builds the `buildFull` and `peersOf` functions the way `scripts/capture.mjs` builds them today (using `lib/peer-group.js#selectPeerGroup` and `createApi({ store, logger }).sectorPeers`), then calls `buildTrackedList` from `lib/tracked.js`. With `withSources: true` it also returns, per symbol, the source label (Component 3) and the last-capture date (Component 4), for the Tracked_List route. With `withSources: false` (the CLI's use) it returns a plain array of symbols, unchanged from today.
- `run({ source, startedBy, onProgress, timeBudgetMs })` builds the Tracked_List (via `trackedList()`), then calls `runCapture` from `lib/capture.js` with the same `buildFull`/`peersOf`/`timeBudgetMs` (default 240000 ms) arguments the CLI uses today, plus a progress callback that `runCapture` is extended to call before each symbol (see "Changes to `lib/capture.js`" below). Around that call it writes the Progress_Record before the run and clears it in a `finally`, and after the run it prepends a Run_Record to `capture:runs`. It returns the same result shape `runCapture` returns today (`{ done, failed, failures, written, resumePointRemains, startedAt, endedAt }`).

`lib/capture-job.js` holds no HTTP concerns — it is called the same way by the CLI, the Server route handler, and later the Lambda.

#### Changes to `lib/capture.js`

`runCapture` gains an optional `onProgress(index, symbol)` callback, invoked synchronously right before each symbol starts (after the time-budget check, before `captureSymbol`). This is the only change to `lib/capture.js`; `captureSymbol`, `StoreError`, and the existing exports are untouched, so `scripts/capture.mjs` keeps working either by ignoring the new parameter or by going through `lib/capture-job.js` as Requirement 12.2 asks.

### 3. Tracked_List source labels (`lib/tracked.js` extension) (Requirement 7)

`buildTrackedList` already returns a flat array. The design adds a second, optional return shape used only by `lib/capture-job.js#trackedList({ withSources: true })`: alongside building the list, it also records, for each symbol, how it entered the list:

- For a watch-listed symbol: `watchlist (N users)`, where N is the count of distinct users whose `watchlist` contains it (computed while scanning `store.users.list()`, the same scan `readWatchlists` already performs).
- For a peer-only symbol: `peer of X`, where X is the first watch-listed symbol (in the iteration order `buildTrackedList` already uses) whose peer group introduced it. The existing loop already iterates watched symbols in order and adds unseen peers; attributing each newly-seen peer to the current watched symbol at the point it is first added requires no additional Yahoo calls.

This bookkeeping lives in `lib/tracked.js` itself (a `buildTrackedListWithSources` helper, or a `{ withSources }` option on `buildTrackedList` that additionally returns a `Map<symbol, source>`), because it is a pure function of the same data `buildTrackedList` already computes. `lib/capture-job.js` calls it and merges in the last-capture date.

### 4. Last capture date per symbol (Requirement 7)

Decision: the field is **`capturedAt`** is not enough on its own, because `mergePeriod` (`lib/sources/yahoo-periods.js`) only sets `capturedAt` once, on first write, and afterwards advances `revisedAt` (reported-value changes) or `scoredAt` (metrics/score-only changes) — see the comment block at the top of `mergePeriod`. The most recent moment *any* activity touched a symbol's periods is the max of all three stamps across all of its Period_Records:

```
lastCapture(symbol) = max over records r of store.periods.list(symbol):
  max(r.capturedAt, r.revisedAt, r.scoredAt)   // ignoring null/undefined entries
```

`lib/capture-job.js` computes this once per symbol (one `store.periods.list(symbol)` call, already needed for Requirement 4's period counts, see Component 5) and reuses the result for both the Tracked_List route (Requirement 7.3) and the per-symbol period-count route (Requirement 4). A symbol with no Period_Records has no date (`null`, rendered as a dash per Requirement 7.5 / 4.3).

### 5. Saved periods per tracked symbol (Requirement 4)

Implemented as part of the `GET /api/admin/capture` handler (it is naturally computed alongside the Tracked_List and reuses the same `store.periods.list(symbol)` reads): for each symbol of the Tracked_List,

```
fyCount     = records.filter(r => r.kind === 'annual').length
quarterCount = records.filter(r => r.kind === 'quarterly').length
latestPeriod = records.length ? records.map(r => r.period).sort().at(-1) : null   // 'FY2025' / '2025-Q3' sort lexically in period order within a symbol
```

`lib/store.js#periods.list(symbol)` already returns records sorted by `periodEnd` ascending, so `latestPeriod` is simply the `period` of the last element, without a separate sort.

### 6. `lib/jobs.js` — Job_Registry (Requirement 8)

```js
function createJobRegistry() {
  const jobs = { capture: null, backtest: null }; // null | { startedAt, source?, startedBy?, progress }
  return {
    start(name, info) { if (jobs[name]) return false; jobs[name] = { startedAt: Date.now(), ...info }; return true; },
    update(name, patch) { if (jobs[name]) Object.assign(jobs[name].progress ??= {}, patch); },
    finish(name) { jobs[name] = null; },
    isRunning(name) { return Boolean(jobs[name]); },
    snapshot(name) { return jobs[name] ? { ...jobs[name] } : null; }
  };
}
module.exports = { createJobRegistry };
```

One process-wide instance is created in `server.js` (and in `lambda/handler.js`'s factory, where `capture` is simply never started since the Lambda's start-capture route 404s). `lib/api.js#checkBacktest` and `startBacktest` take this registry as a dependency (`createApi({ store, logger, fetchImpl, jobs })`) and replace the module-level `backtestRunning` boolean with `jobs.start('backtest', {})` / `jobs.finish('backtest')`, preserving the existing 409 behaviour and message (Requirement 8.9) — `start` returning `false` means "already running", exactly like the old boolean check.

The Server's start-capture route claims the `capture` slot in this same registry before calling `lib/capture-job.js#run`, and releases it when the call settles (success or throw), so a crash cannot leave the in-process slot stuck even if the Cache_Table write in `finally` inside `capture-job.js` also fails.

### 7. Admin routes (all in `lib/auth.js`'s merged `ADMIN` map via `adminRoutes`) (Requirements 3, 4, 5, 6, 7, 8)

All built in a new small module `lib/admin-routes.js` that `server.js` constructs and passes to `createAuth({ ..., adminRoutes })`, keeping `lib/auth.js` free of capture/job/health-specific code:

```js
function createAdminRoutes({ store, logger, jobs, captureJob, lambdaMode = false } = {}) { ... return { 'GET /api/admin/system': ..., ... }; }
```

| Method & path | Handler behaviour |
|---|---|
| `GET /api/admin/system` | Runs the three Health_Checks in parallel (Component 8), gathers table item counts, `CATALOG_VERSION`, server start time, and `process.version`. Always 200 (individual check failures are reported inside the body, not as an HTTP error), unless an unexpected exception escapes (500, per Requirement 13.5). |
| `GET /api/admin/capture` | Reads `capture:last-run`, `capture:resume`, `capture:progress` from the Cache_Table, reads `capture:runs` (Run_History), and computes the per-symbol saved-period counts (Component 5) over the Tracked_List. 502 with a plain message if the Cache_Table read fails (Requirement 3.6) or if the Period_Table read fails (Requirement 4.4), each reported independently so one outage does not blank the other section. |
| `POST /api/admin/capture/run` | Express only. 409 if `jobs.isRunning('capture')` or an existing non-stale Progress_Record has `source !== 'server'` (Requirement 5.2–5.3). Otherwise claims the Job_Registry slot, starts `captureJob.run({ source: 'server', startedBy: s.email, onProgress, timeBudgetMs: 240000 })` without awaiting it, and responds `202 { runId }` immediately. `runId` is a `crypto.randomUUID()` minted by the route handler and threaded through as a correlation id stored on the in-memory job entry and in the Run_Record (not a new persisted index — the Run_History remains keyed by position, `runId` is for the client to correlate its own request, not for lookup). On Lambda, this route is simply absent (404, Requirement 5.8), not defined in `lambdaMode`. |
| `POST /api/admin/capture/resume/clear` | 409 if `jobs.isRunning('capture')` (Requirement 6.3); otherwise `store.put('capture:resume', null)` and 200. Defined identically for Express and Lambda (Requirement 6.5) since it is a pure Cache_Table write. |
| `GET /api/admin/jobs` | Reads `jobs.snapshot('capture')` and `jobs.snapshot('backtest')` for the current process, and additionally re-derives capture "running" state from the persisted Progress_Record so a Capture_CLI run on another process is visible (Requirement 8.4–8.5): if `jobs.snapshot('capture')` is null, read `capture:progress`; if present and `heartbeatAt` is within 3 minutes, report it as running with `source` from the record; if older, report `stale: true` and not running. |
| `GET /api/admin/tracked` | Calls `captureJob.trackedList({ withSources: true })`, returns `{ symbols: [{ symbol, source, lastCapture }], total }`. No email, user id, or display name (Requirement 7.4) — the `source` string embeds only a count, never an address. |

`/api/admin/users*` stays defined inside `lib/auth.js` exactly as today (Requirement 10.6).

### 8. Health checks (`GET /api/admin/system`) (Requirement 9)

Three checks run with `Promise.allSettled` plus a 3-second timeout race per check (`Promise.race([check(), timeout(3000)])`):

- **DynamoDB**: `store.ping()` (already a cheap `ListTablesCommand` with `Limit: 1`), timed. Reports `{ status, ms, error? }` plus, outside the timed check, `{ host, port, local }` derived from the endpoint `lib/store.js` already resolves (`store.local`, parsed from `process.env.DYNAMODB_ENDPOINT`), or `{ host: 'AWS', local: false }` when not local.
- **Cognito**: a cheap authenticated call through the existing auth config — `DescribeUserPoolCommand({ UserPoolId })` (no secrets in the response actually used; only `{ status, ms }` is kept). Reuses the Cognito client already built by `lib/auth.js`'s `awsClients(config)`; the admin-routes module receives the `auth` instance (or just its Cognito client) as a dependency so it does not re-derive config. If auth is disabled (`auth.enabled === false`), this check reports `{ status: 'failed', error: 'not configured' }` without a network call.
- **Yahoo**: a small, uncached quote request (e.g. `fetchChart('AAPL', '1d')`-equivalent, or the existing `quotes()` route function's underlying fetch), bypassing `store.cached` so the health check always reflects live reachability. Reports `{ status, ms, error? }`.

Table item counts: for each of `cache`, `snapshots`, `sessions`, `users`, `periods`, `backtests` (from `store.tables`), call `DescribeTableCommand` and read `Table.ItemCount` (an approximate, periodically-updated count — acceptable per Requirement 9.6's wording "approximate"). A per-table failure yields `{ name, itemCount: null, error: e.name }` and does not stop the other tables (Requirement 9.7).

Nothing in this route ever includes `accessKeyId`, `secretAccessKey`, tokens, cookie values, the Cognito client secret, or an email address (Requirement 9.10) — every field returned is a status enum, a count, a timestamp, or a version string.

### 9. Page structure (Requirements 1, 2, 3, 4, 7, 8, 9, 10)

- `admin.html`: same shell pattern as `backtest.html` (header, `<link rel="stylesheet" href="styles.css">`, a `<main>` with one `<section>` per area), loading `src/admin.js` as a module and Chart.js is not needed (no charts on this page).
- `src/admin.js`: on load, calls `GET /api/auth/session` (reusing the same endpoint `src/auth.js` already calls) to decide between three states:
  - signed out → redirect to `index.html` (or render a "sign in" link to it), Requirement 1.6.
  - signed in, not admin → render only the "Administrators only" message, no further Admin_API call, Requirement 1.5.
  - signed in, admin → render the five sections (System, Data capture, Jobs, Tracked list, Users) and call each section's `GET` route once, then set up polling.
- Polling: a single interval drives the Jobs section at 3 s while any job is running, else 30 s (Requirement 8.7); the Data-capture section polls at 3 s only while the Admin_Page's own started Capture is in flight (Requirement 5.5), and reloads once (not on the generic interval) when that Capture ends (Requirement 5.6).
- `src/admin-users.js`: the users section (invite form, table, resend/disable/enable/delete actions, the "You" row, delete confirmation) extracted from `src/auth.js`'s `users-panel`/`loadUsers`/`userAction` code, adapted to render into `admin.html`'s Users section instead of a side panel, and exporting a small object (e.g. `adminUsers.mount(container)`) that `src/admin.js` calls once admin access is confirmed.
- `src/auth.js` loses the `users-btn`, `users-panel`, `loadUsers`, `userAction`, and invite-form wiring (Requirement 2.4); the account menu gains an "Admin" link in the same position the "Users" button occupied, shown only when `this.me.isAdmin` (replacing the `users-btn` visibility toggle), linking to `admin.html`.
- `server.js`: adds `app.get('/admin.html', file('admin.html'))` next to the existing `backtest.html` route, and `src/admin.js`/`src/admin-users.js` are served by the existing `app.use('/src', express.static(...))` line — no new static mount needed.

### 11. Left menu (Requirement 16)

- `admin.html` gains `<nav id="admin-menu" aria-label="Admin sections">` with five links `<a href="#system" data-section="admin-system">System</a>` … in the Requirement 16 order, beside the sections inside `#admin-content` (a two-column grid: menu 14rem, content the rest).
- `src/admin.js` `showSection(hash)`: maps the fragment to a section id (unknown or empty → `system`), sets the `hidden` class on the other sections, `aria-current="page"` on the current link, and runs on load and on `hashchange`. Sections stay in the DOM, so polling, the Start capture and Clear resume actions and the Users code keep working while hidden.
- CSS: `@media (max-width: 768px)` turns the grid into one column and the menu into a horizontal, scrollable row of tabs.

### 12. Table control (Requirement 17)

- New pure ES module `src/table-control.js`:
  - `applyView(rows, columns, state)` → `{ rows, total, filtered, page, pages, from, to }`; `rows` are plain objects, `columns` are `{ key, label, type: 'text'|'number'|'date', get?(row) }`, `state` is `{ q, sort: { key, dir }, page, size }`. Filter: any column's text contains `q` (case-insensitive). Sort: by `type`, nulls and empty strings last in both directions, stable for ties. Page: clamps `page` into `1..pages`.
  - `mountTable(container, { id, columns, rows, paged, searchable, renderCell?, rowAttrs? })` renders the search box, the header buttons with `aria-sort`, the body, and the pager (Previous, Next, size select 10/25/50/100, "Rows X–Y of N"), and keeps `state` per `id` in a module map so a re-render (refresh or section switch) keeps search, sort and page. `update(rows)` re-renders with new data without resetting the state.
  - Text only through `textContent`; `renderCell` returns DOM nodes (used by Users for the action buttons).
- `src/admin.js` uses `mountTable` for system tables (sort only), failed symbols, run history, saved periods and tracked list. `src/admin-users.js` uses it with `rowAttrs` → `{ 'data-email': email }` and `renderCell` for status and actions, inside `<tbody id="users-body">`.

### 10. Lambda parity (Requirements 5, 6)

`lambda/handler.js` builds its `adminRoutes` with `lambdaMode: true`, which omits `POST /api/admin/capture/run` entirely from the map (so it falls through to the `ADMIN` map lookup, which itself falls through to the generic 404 for an unmapped `/api/admin/*` path, exactly like any other unknown admin path today) — Requirement 5.8. All other new routes (`system`, `capture` GET, `capture/resume/clear`, `jobs`, `tracked`) are identical functions shared with `server.js`, since none of them depend on Express-specific behaviour (no streaming, no long-running work kicked off from Lambda). `template.yaml` is unchanged (Requirement 14.5 note only, no infra change).

## Data Models

### `capture:runs` (Cache_Table, key `capture:runs`, value = array, newest first, max 20)

```json
[
  {
    "startedAt": 1732864000000,
    "endedAt": 1732864240000,
    "done": 38,
    "failed": 2,
    "written": 57,
    "resumePointRemains": false,
    "source": "cli",
    "startedBy": null,
    "failures": [ { "symbol": "XOM", "error": "Symbol not found: XOM.BK" } ]
  }
]
```

- `failures`: at most 50 entries, each `{ symbol, error }` with `error` truncated to 200 characters (Requirement 11.4 / 13.6).
- `startedBy`: the Administrator's email, present only when `source === "server"` (Requirement 11.5); `null` for `cli` and `lambda`.
- Stored with the Cache_Table's normal default TTL semantics (`store.put` default 7-day TTL is too short for a history meant to persist; `lib/capture-job.js` passes an explicit long TTL, e.g. 90 days, when writing `capture:runs`, since Requirement 11 does not ask for it to expire quickly — only `capture:progress` has the 1-hour cap).

### `capture:progress` (Cache_Table, key `capture:progress`, value = single object or absent/null)

```json
{ "startedAt": 1732864000000, "index": 11, "total": 40, "symbol": "KBANK", "source": "server", "heartbeatAt": 1732864031000 }
```

Written with a TTL of at most 1 hour (`store.put('capture:progress', record, 3600)`), so a crashed process's record expires on its own (Requirement 11.11). Set to `null` in a `finally` around the capture run, for both a clean end and an aborted run (Requirement 11.8).

### Job_Registry entries (in-process only, not persisted)

```js
// jobs.snapshot('capture')
{ startedAt: 1732864000000, source: 'server', startedBy: 'admin@example.com', progress: { index: 11, total: 40, symbol: 'KBANK' } }
// jobs.snapshot('backtest')
{ startedAt: 1732864100000, progress: {} }
```

### `GET /api/admin/jobs` response

```json
{
  "capture": { "running": true, "stale": false, "startedAt": 1732864000000, "source": "server", "progress": { "index": 11, "total": 40, "symbol": "KBANK" } },
  "backtest": { "running": false, "startedAt": null, "progress": null }
}
```

### `GET /api/admin/capture` response

```json
{
  "lastRun": { "startedAt": 1732864000000, "endedAt": 1732864240000, "done": 38, "failed": 2, "resumePointRemains": false },
  "resume": { "symbol": "KBANK", "index": 11, "savedAt": 1732864031000 },
  "progress": { "startedAt": 1732864000000, "index": 11, "total": 40, "symbol": "KBANK", "source": "server", "heartbeatAt": 1732864031000 },
  "runs": [ /* capture:runs, newest first, up to 20 */ ],
  "periods": [
    { "symbol": "KBANK", "fiscalYearCount": 6, "quarterCount": 18, "latestPeriod": "2025-Q3" },
    { "symbol": "SCB.BK", "fiscalYearCount": 0, "quarterCount": 0, "latestPeriod": null }
  ]
}
```

`lastRun`, `resume`, `progress` are each `null` when no such record exists (Requirement 3.5: "no capture has ever run" is `lastRun === null`).

### `GET /api/admin/tracked` response

```json
{ "symbols": [ { "symbol": "KBANK", "source": "watchlist (3 users)", "lastCapture": "2025-11-20T08:00:00.000Z" }, { "symbol": "SCB.BK", "source": "peer of KBANK", "lastCapture": null } ], "total": 2 }
```

### `GET /api/admin/system` response

```json
{
  "health": {
    "dynamodb": { "status": "ok", "ms": 12, "host": "localhost", "port": 8000, "local": true },
    "cognito": { "status": "ok", "ms": 140 },
    "yahoo": { "status": "failed", "ms": 3000, "error": "timeout" }
  },
  "tables": [
    { "name": "stock-dashboard-local-cache", "itemCount": 4231, "error": null },
    { "name": "stock-dashboard-local-periods", "itemCount": null, "error": "ResourceNotFoundException" }
  ],
  "catalogVersion": "a1b2c3d4e5f6",
  "serverStartedAt": "2025-11-29T02:00:00.000Z",
  "nodeVersion": "v22.11.0"
}
```

### `POST /api/admin/capture/run` responses

- `202 { "runId": "f1b2..." }` — started.
- `409 { "error": "A capture is already running" }` — Job_Registry slot held, or a non-stale Progress_Record from another source.
- `404` (Lambda only, route absent).

## Error Handling

- Every admin route follows the pattern already used throughout `lib/auth.js`: a handler either returns a `{ status, body }` result directly, or throws, and `handle()`'s existing `catch` turns any thrown error into `500 { error: 'Internal server error' }` while logging only the route key and `e.name` (Requirement 13.5), exactly as it does today for `/api/admin/users*`.
- A Cache_Table outage on `GET /api/admin/capture` is caught inside that handler specifically (not left to the generic 500) and turned into `502` with a short plain message, independently for the capture-records part and the periods part, so one outage does not blank the whole response (Requirement 3.6, 4.4).
- `POST /api/admin/capture/run` never lets an exception thrown inside the capture itself reach the HTTP response, because the response is sent before the capture runs (202, fire-and-forget); any error inside the run is caught by `lib/capture-job.js#run`'s own `try/finally`, logged, and recorded as an aborted Run_Record — the Job_Registry slot is still released in the route's own `finally` on the detached promise.
- `GET /api/admin/system`'s three health checks and the six `DescribeTable` calls are each wrapped individually (`Promise.allSettled`-style), so a single dependency or table failure degrades that one entry to a `failed`/`null` state rather than failing the whole request.
- Validation and 400s are not needed for these routes: none of them take a body (all are GET or parameterless POST), aside from implicitly requiring a valid session, which `handle()` already enforces before invoking any `ADMIN` handler.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Non-administrators are always rejected

For any Admin_API route and for any signed-in user whose session groups do not include `admin`, the response status is 403 and no field of the Cache_Table, Periods_Table, or Job_Registry is modified by the request.

**Validates: Requirements 1.3, 1.4**

### Property 2: Sessionless requests are always rejected

For any Admin_API route and for any request carrying no valid session cookie, the response status is 401.

**Validates: Requirements 1.2**

### Property 3: Run_History never exceeds 20 entries and stays newest-first

For any sequence of completed Capture runs, after each run's Run_Record is prepended, `capture:runs` holds at most 20 entries, and for any two entries at positions i < j, entry i's `endedAt` is greater than or equal to entry j's `endedAt`.

**Validates: Requirements 3.4, 11.2**

### Property 4: Failure list is bounded and truncated

For any Capture run, the Run_Record's `failures` array has at most 50 entries, and every entry's `error` string has at most 200 characters.

**Validates: Requirements 11.4, 13.6**

### Property 5: Progress_Record lifecycle brackets every run

For any Capture run, whether it ends normally or is aborted by an error, a Progress_Record exists with `index` strictly increasing from 0 while the run is in progress, and `capture:progress` is null immediately after the run ends.

**Validates: Requirements 11.6, 11.7, 11.8, 5.10**

### Property 6: A running Capture blocks a second start

For any state where the Job_Registry already holds a `capture` entry, or a non-stale Progress_Record exists whose `source` is not `server`, a request to start a Capture is rejected with 409 and leaves the existing job and all status records unchanged.

**Validates: Requirements 5.2, 5.3**

### Property 7: Clearing the resume point is blocked while a Capture runs

For any state where a Capture is running, a request to clear the resume point is rejected with 409 and the Resume_Point value is unchanged; for any state where no Capture is running, the request sets the Resume_Point to null.

**Validates: Requirements 6.2, 6.3**

### Property 8: Stale heartbeat implies not running

For any Progress_Record, the Capture is reported as running if and only if a Progress_Record exists and `heartbeatAt` is within 3 minutes of the current time; otherwise it is reported as stale and not running.

**Validates: Requirements 8.4, 8.5**

### Property 9: Tracked_List responses carry no identity data

For any Tracked_List response, no element's `source` or `symbol` field contains an `@` character or any value drawn from a user record's email or display name.

**Validates: Requirements 7.4, 13.2**

### Property 10: Saved-period counts match the Period_Table

For any tracked symbol and any set of saved Period_Records for it, the reported `fiscalYearCount` equals the number of records with `kind === 'annual'`, the reported `quarterCount` equals the number with `kind === 'quarterly'`, and the reported `latestPeriod` equals the `period` of the record with the greatest `periodEnd`, or null when there are no records.

**Validates: Requirements 4.1, 4.3**

### Property 11: Last-capture date is the maximum of the three stamps

For any symbol with at least one Period_Record, the reported last-capture date equals the maximum, over all of its records, of `capturedAt`, `revisedAt`, and `scoredAt` (ignoring absent values); for a symbol with no Period_Records, the reported date is null.

**Validates: Requirements 7.3**

### Property 12: Health checks never exceed the timeout and degrade independently

For any combination of dependency response times, each of the three Health_Checks reports within 3 seconds of being called, and a slow or failing dependency's check reports `failed`/`timeout` without preventing the other two checks' results from being returned.

**Validates: Requirements 9.2, 9.4**

### Property 13: A table failure does not blank the table list

For any set of tables where some `DescribeTable` calls fail and others succeed, the response includes one entry per requested table, with `itemCount: null` and an error name for the failed ones and the real count for the rest.

**Validates: Requirements 9.6, 9.7**

### Property 14: Health and system responses carry no secrets

For any system-health response, no field's value matches a credential-shaped string (an access key id, a secret, a token, a cookie value, or an email address).

**Validates: Requirements 9.10, 13.4**

### Property 15: A running backtest blocks a second start or check, independent of caller

For any state where the Job_Registry holds a `backtest` entry, any subsequent `checkBacktest` or `startBacktest` call is rejected with 409 and the message "A backtest is already running", and the Job_Registry's `backtest` entry is unchanged by the rejected call.

**Validates: Requirements 8.9**

### Property 16: Admin-only rendering never parses server text as HTML

For any string value returned by an Admin_API route and inserted into the Admin_Page DOM, the rendered text equals the original string exactly (no tag, attribute, or entity in the input is interpreted as markup).

**Validates: Requirements 13.1**

### Property 17: Search keeps only matching rows

For any rows and search text, every row `applyView` returns contains the text (ignoring case) in at least one column, and every input row that contains it is counted in `filtered`.

**Validates: Requirements 17.2**

### Property 18: Sort orders rows and puts empty values last

For any rows and column, ascending output is non-decreasing by the column's type and descending output is non-increasing, empty values come last in both directions, and the output is a permutation of the filtered rows.

**Validates: Requirements 17.3**

### Property 19: Pages partition the filtered rows

For any filtered rows and page size, the pages together contain every filtered row exactly once, each page holds at most `size` rows, and `from`/`to` match the page shown.

**Validates: Requirements 17.4**

## Testing Strategy

**Unit and property tests** (Node's built-in test runner plus `fast-check`, following the existing `test/*-check.mjs` pattern — each test file is a standalone script, not a framework suite):

- `test/capture-check.mjs` (updated): property tests for Run_History trimming (Property 3), failure bounding and truncation (Property 4), and the Progress_Record lifecycle including an aborted run (Property 5). Example-based cases for the CLI summary line and exit codes (Requirement 12.3–12.5, unchanged behaviour).
- `test/tracked-check.mjs` (updated): property tests for source-label correctness and the absence of identity data (Property 9), and an example-based case for the `peer of X` attribution picking the first watch-listed owner.
- New `test/admin-api-check.mjs`: starts a Server on port 3100 (never 3000) against fixtures/DynamoDB Local test tables, and tests, by example: 401 with no session, 403 for a non-admin session, 202 then 409 for two back-to-back start-capture requests, 409 for clear-resume while running, and 404 for start-capture through the Lambda handler factory. Also asserts the shape (keys present, types) of every new route's response. Covers Property 1, 2, 6, 7, 15 with representative examples plus a short property run for Property 6/7 using randomly interleaved start/clear requests.
- New `test/admin-ui-check.mjs`: a `puppeteer-core` script (matching `backtest-ui-check.mjs`'s style) against the port-3100 Server, checking the five sections render, the 3-second poll fires while a capture is running (using a fast test double for the capture duration), the "Clear resume point" confirm dialog is shown before the request fires, and that injected HTML in a fixture error message renders as literal text (Property 16).
- Updated `test/auth-ui-check.mjs`: moves its user-management assertions to `admin.html`, and adds an assertion that `index.html` has no `#users-panel` or `#users-btn` element.
- Updated `test/handler-check.mjs`: adds cases for the new GET admin routes answering normally through the Lambda handler, and the start-capture route 404ing through it.
- Updated `test/docs-check.mjs`: checks `docs/requirements.md`'s routes table lists every new route and that `capture:runs`/`capture:progress` are listed among the cache keys.
- New `test/capture-job-check.mjs` (property-based, pure logic only, no AWS calls — uses an in-memory fake store): Property 10 (saved-period counts) and Property 11 (max-of-three-stamps last-capture date), generating random sets of synthetic Period_Records with random `capturedAt`/`revisedAt`/`scoredAt` combinations.
- New `test/health-check.mjs` (property-based with mocked DynamoDB/Cognito/Yahoo clients, no real network calls): Property 12 (timeout and independence) by injecting artificial delays and failures per dependency, Property 13 (per-table failure isolation) by injecting `DescribeTable` failures for a random subset of tables, and Property 14 (no secrets in the response) by scanning the full JSON response for credential-shaped substrings across many generated health states.

**Integration-style checks** (not property-based, per the PBT decision guide — these test wiring, not input-varying logic):

- A `jobs-check.mjs`-style addition (or folded into `admin-api-check.mjs`) verifying `checkBacktest`/`startBacktest` claim and release the Job_Registry slot (Requirement 8.8) with 1–2 examples; this is infrastructure wiring, not a pure function of varying input.
- `GET /api/admin/system`'s real AWS calls (when run against DynamoDB Local / the Cognito emulator) are smoke-tested with 1 example confirming the shape and the `local: true` branch; the parallel-timeout logic itself is covered by the property test above using fakes, keeping the expensive real calls to a minimum.

All suites that start a Server start it on port 3100 and never touch port 3000 (Requirement 15.7); existing suites that already use port 3100 are unaffected.

**Property test configuration**: minimum 100 iterations per property test; each test is tagged in the form `Feature: admin-console, Property N: <title>`, matching its Correctness Properties entry above.
- `table-control-check` (new, offline, fast-check): Properties 17, 18 and 19 on `applyView`, plus examples for numbers vs text vs dates and empty-last sorting.
- `admin-ui-check`: the left menu (five entries, one section shown, `aria-current`, fragment on click, reload and back keep the section, unknown fragment shows System, keyboard), a 768 px viewport shows the tab row, and search, sort (`aria-sort`), page size and Previous/Next on the tracked list with a fixture larger than one page; state kept across a refresh and a section switch; hostile text stays literal.
- `auth-ui-check`: user actions still work after searching the Users table.

## Step-level progress, per-stock results, activity log, market data, and the stock panel (Requirements 18–25)

This section adds to the design above without changing it: Requirements 1–17 keep the routes, records,
and modules already described (`lib/jobs.js`, `lib/capture-job.js`, `lib/admin.js`, `src/table-control.js`,
`src/admin.js`). The additions below are new fields on existing records, one new shared module
(`lib/market.js`), three new routes, and new sections of `admin.html`.

### 13. Step-level capture progress (Requirement 18)

`captureSymbol` (`lib/capture.js`) gains an optional `onStep(step, info)` callback, called synchronously
at the start of each Capture_Step, in this order: `fetching` → `peers` → `splitting` → `scoring` (called
once per period, with `info = { periodIndex, periodTotal, periodName }`) → `merging` → `writing`. This is
the only change inside `captureSymbol` itself; a caller that omits `onStep` sees no behaviour change, so
`scripts/capture.mjs`'s direct use of `lib/capture.js` (bypassed today in favour of `lib/capture-job.js`,
per Requirement 12.2) is unaffected either way.

`runCapture` (`lib/capture.js`) passes its own `onStep` through to `captureSymbol`, built from a new
`onProgress`-adjacent callback that `lib/capture-job.js#run` supplies. The Step_Record is **merged into
the same `capture:progress` object** already written before each symbol (Component 11 of the Req 1–17
design), not a second record:

```js
// lib/capture-job.js — the onStep handler passed into runCapture
let lastWriteAt = 0;
let counts = { okCount: 0, failedCount: 0, writtenCount: 0 };
const onStep = (step, info = {}) => {
  const budgetLeftMs = Math.max(0, timeBudgetMs - (Date.now() - startedAt));
  const patch = {
    step, stepStartedAt: Date.now(),
    market: marketOf(currentSymbol), exchange: currentExchange,
    periodIndex: info.periodIndex ?? null, periodTotal: info.periodTotal ?? null, periodName: info.periodName ?? null,
    okCount: counts.okCount, failedCount: counts.failedCount, writtenCount: counts.writtenCount,
    budgetLeftMs
  };
  const now = Date.now();
  if (step !== lastStep || now - lastWriteAt >= 1000) { // throttle: coalesce same-step writes to 1/s
    writeProgress(store, { ...baseProgress, ...patch }, logger); // fire-and-forget, same helper as today
    lastWriteAt = now; lastStep = step;
  }
};
```

Design decisions:

- **Throttle rule**: a write happens immediately on every *step change* (`fetching` → `peers` → … →
  `scoring` period 1 of 9 → `scoring` period 2 of 9 → …, each period change counts as a step change), and
  at most once per second while the step does not change (Requirement 18.3). The heartbeat (`heartbeatAt`)
  keeps updating on the existing per-symbol write in `runCapture`'s loop regardless of the step throttle,
  so staleness detection (Property 8, Requirements 8.4–8.5) is unaffected by this throttle.
- **Position-only fallback**: when a Progress_Record has no `step` field (a Capture_CLI run on an older
  binary mid-deploy, or the instant before the first `onStep` call), `GET /api/admin/jobs` and the Admin_Page
  render the existing `"symbol 12 of 40"` text with no step line (Requirement 18.8) — the new fields are
  additive and optional on read.
- **Step order constant**: `lib/capture.js` exports `CAPTURE_STEPS = ['fetching', 'peers', 'splitting', 'scoring', 'merging', 'writing']`,
  used by `src/admin.js` only to validate/order the Jobs_Live_Line, not to drive capture logic.
- A write failure inside `onStep` is caught and logged the same way `writeProgress` already catches and
  logs every other progress write failure (Requirement 18.5) — `onStep` never throws into `captureSymbol`.

`GET /api/admin/jobs` (Component 7) is extended to pass through the Step_Record fields verbatim from the
Progress_Record (`step`, `stepStartedAt`, `market`, `exchange`, `periodIndex`, `periodTotal`, `periodName`,
`okCount`, `failedCount`, `writtenCount`, `budgetLeftMs`) inside `capture.progress`, alongside the existing
`index`/`total`/`symbol`.

### 14. Per-stock run results (Requirement 19)

`runCapture` accumulates a `results` array (one Stock_Result per symbol of the Tracked_List for that run)
alongside the existing `done`/`failed`/`written` counters, and stores it on the Run_Record written in
`prependRun` (`lib/capture.js`):

```js
// Stock_Result, one per stock of the Tracked_List in a run
{
  symbol: 'KBANK.BK', market: 'TH', exchange: 'SET',
  status: 'ok',          // 'ok' | 'failed' | 'not-reached'
  ms: 5120,               // wall time captureSymbol took for this stock
  periodsFound: 9, added: 1, revised: 1, rescored: 2, unchanged: 5,
  note: ''                // error text (failed) or a short remark, cut to 200 chars
}
```

- For a stock that completes normally, `status: 'ok'`; its `added`/`revised`/`rescored`/`unchanged` counts
  come from classifying each period's `mergePeriod` outcome (Component in `lib/sources/yahoo-periods.js`):
  a period with no prior saved record is `added`; a period whose merge set `revisedAt` is `revised`; a
  period whose merge set `scoredAt` without `revisedAt` is `rescored` (re-scoring only, matching the
  "Re-scoring counts as rescored" decision); a period whose merge changed nothing (`changed: false`) is
  `unchanged`. `periodsFound` is `incoming.length` from `captureSymbol`'s own count.
- For a stock whose `captureSymbol` call throws (a per-symbol failure, not a `StoreError`), `status: 'failed'`,
  `note` is the error message cut to 200 characters, and all count fields are 0.
- For a stock the time budget prevented from starting, `status: 'not-reached'`, `ms: null`, all counts 0,
  `note: ''`. These entries are appended for the remaining symbols of the Tracked_List once the budget loop
  breaks, so the `results` array always covers the full Tracked_List for that run (Requirement 19.1), not
  just the symbols that were attempted.
- The array is capped at 500 entries (`results.slice(0, 500)`, Requirement 19.3) before being written;
  `note` is cut to 200 characters per entry (Requirement 19.4) using the same truncation helper already
  used for `failures[].error`.
- `prependRun` keeps the Run_History at the newest 20 Run_Records including their `results` list
  (Requirement 19.5); a large `results` array is stored through the Cache_Table's existing value-chunking
  (`store.put`'s chunking for large values, already used for other big records — Requirement 19.6), so no
  new storage mechanism is introduced.
- A Run_Record written before this feature has no `results` key; `GET /api/admin/capture`'s `runs` array
  passes such records through unchanged, and `src/admin.js` shows "No per-stock results for this run"
  when `results` is absent (Requirement 19.10).
- The run-history table row computes `Markets` (`"TH 18 · US 22"`) by counting `results` entries by `market`,
  and `Source` shows `"server (one stock)"` for a Recapture's single-entry run (Component 16).

### 15. Live activity log (Requirement 20)

New Cache_Table key `capture:log`, a ring buffer of the newest 200 Log_Events, written by
`lib/capture-job.js` (shared by the CLI and the Server, Requirement 20.9):

```js
// Log_Event
{ at: 1732864011000, symbol: 'KBANK.BK', market: 'TH', step: 'Scoring', detail: 'FY2024 (3 of 9)' }
```

- `runCapture` calls a new `onLog(event)` hook (supplied by `lib/capture-job.js`, mirroring `onProgress`/`onStep`)
  once per completed step detail and once per stock result (Requirement 20.1). `lib/capture-job.js` buffers
  these in memory during the run and flushes them to `capture:log` with the same once-per-second throttle
  used for the Progress_Record (a shared throttle timer, not a second one), prepending new events and
  keeping only the newest 200 (Requirement 20.2).
- At the start of a run (`run()` in `lib/capture-job.js`, before calling `runCapture`), the Activity_Log is
  replaced with an empty list (`store.put('capture:log', [], ...)`, Requirement 20.3) so a new run's log
  never mixes with a previous run's.
- Stored with a TTL of at most 1 day (`store.put('capture:log', events, 86400)`, Requirement 20.4).
- `detail` text is produced by small formatter functions colocated with the `onLog` call sites, for example
  `` `fetched ${fy} FY + ${q} Q, ${items} line items` ``, `` `${n} peers (${sector}, industry)` ``,
  `` `wrote ${written} periods (${added} added, ${revised} re-scored), ${unchanged} unchanged` ``, or
  `` `failed: ${message}` ``, each cut to 200 characters (Requirement 20.5).
- New route `GET /api/admin/capture/log` (admin only, defined in `lib/admin.js`, identical for Express and
  Lambda since it is a pure Cache_Table read) returns `{ events: [...] }`, newest first (Requirement 20.6).
- `src/admin.js` renders the Activity_Log inside the Jobs section as a table (columns Time, Stock, Market,
  Step, Detail) using `mountTable` with search, sort, and pagination (Requirement 20.7), and polls
  `GET /api/admin/capture/log` every 3 seconds while a Capture is running, reusing the Jobs section's
  existing 3s/30s polling decision (Requirement 20.8).
- A write failure inside the log flush is caught and logged, and the Capture continues (Requirement 20.10),
  the same pattern as every other status-record write in this feature.

### 16. `lib/market.js` — shared market and exchange rule (Requirement 21)

New module, extracted from the existing `marketOf` in `lib/backtest/config.js` with the exact same rule
(symbol ending `.BK` → `TH`; symbol with no suffix → `US`; symbol with any other suffix → the literal
string returned today, `'OTHER'`):

```js
// lib/market.js
function marketOf(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return null;
  if (/\.BK$/.test(s)) return 'TH';
  if (/\.[A-Z]{1,3}$/.test(s)) return 'OTHER';
  return 'US';
}
module.exports = { marketOf };
```

`lib/backtest/config.js` re-exports this same function (`const { marketOf } = require('../market'); ... module.exports = { ..., marketOf };`)
so every existing caller of `require('./backtest/config.js').marketOf` keeps working unchanged
(Requirement 21.1); `lib/capture-job.js`, `lib/admin.js`, and the stock route (Component 18) import
`lib/market.js` directly, so neither depends on `lib/backtest/` for a plain market lookup.

Display note: the Admin_Page shows `'OTHER'` as "Other" (a display-only capitalisation in `src/admin.js`,
not a change to the value the API returns), matching the filter-chip and mockup label "Other" used
throughout Requirements 21–22 and the mockups below.

- **Exchange**: `lib/capture-job.js#run`'s per-symbol loop already receives the `full` quote payload from
  `buildFull(symbol)` (the same object `captureSymbol` uses) before writing each Stock_Result; it reads
  `full?.summary?.price?.exchangeName` style fields already present in the Yahoo payload — specifically
  `fullExchangeName`, falling back to `exchangeName` — and saves that string on the Stock_Result and (new
  field) on the Period_Record's top-level `exchange` property when periods are written, making no
  additional Yahoo call (Requirement 21.2). When neither field is present, `exchange` is `null` and every
  display shows a dash (Requirement 21.3).
- **Currency**: unchanged from today — each Statement_Item and Period_Record is shown in the statement's
  own currency as already saved (e.g. THB for a `.BK` symbol), with no conversion performed anywhere in the
  Admin_Console (explicit scope decision, matches the existing backtest rule in `lib/backtest/config.js`
  that forbids cross-currency mixing).
- `src/admin.js` adds a Market column (and an Exchange column where known) to the Tracked list, the
  run-history table (as the `Markets` counts column, Component 14), the Run_Detail table, the Activity_Log
  table, the saved-periods table, the Jobs_Live_Line, and the Stock_Panel header (Requirement 21.4), and the
  Tracked list specifically gets the full column set `Symbol, Market, Exchange, Source, Fiscal years,
  Quarters, Latest period, Last capture, Last result` (Requirement 21.5), market filter chips `All, TH, US,
  Other` (Requirement 21.6), and a count line `"171 tracked · TH 63 · US 108"` recomputed from the chip
  filter and search text together (Requirement 21.7).
- `Last result` on the Tracked list is the `status` field of that symbol's Stock_Result in the newest
  Run_Record that has a `results` list (scanning `capture:runs` newest-first for the first record with a
  non-absent `results`), or a dash when no such record or entry exists (Requirement 21.8).

### 17. Saved-data panel for one stock (Requirement 22)

New route `GET /api/admin/stocks/:symbol` (admin only, available in both Express and Lambda — it is a pure
read), registered in `lib/admin.js` and reached through the new pattern-route matching in `lib/auth.js`
(Component 19 below):

```js
async function stock(req, s) {
  const symbol = req.params.symbol; // already upper-cased and Symbol_Rule-checked by createAuth
  const records = await store.periods.list(symbol); // sorted by periodEnd ascending, as today
  const t = await captureJob.trackedList({ withSources: true });
  const trackedRow = t.symbols.find((r) => r.symbol === symbol);
  if (!records.length && !trackedRow) return fail(404, 'Unknown symbol');
  const full = records[0] || {};
  return ok({
    symbol, market: marketOf(symbol), exchange: full.exchange ?? null, currency: full.currency ?? null,
    tracked: trackedRow ? { source: trackedRow.source } : null,
    periods: records.map((r) => ({
      period: r.period, kind: r.kind, periodEnd: r.periodEnd, fiscalLabel: r.fiscalLabel, price: r.price ?? null,
      capturedAt: r.capturedAt ?? null, revisedAt: r.revisedAt ?? null, scoredAt: r.scoredAt ?? null,
      raw: r.raw || {}, metrics: r.metrics || {}, scores: r.scores || {}, methods: r.methods || {}
    }))
  });
}
```

- **No email addresses**: `tracked.source` is the same user-count / `peer of X` string already produced
  for `GET /api/admin/tracked` (Component 7), never a user record (Requirement 22.17, 7.4 reuse).
- **Missing values stay `null`, never `0`**: every `raw`/`metrics`/`scores` entry Yahoo did not report for a
  period is simply absent from that period's `raw` object (the existing `present(v)` check in
  `mergePeriod` already guarantees this at write time — Requirement 22.9's "missing" rule is therefore a
  read-side rendering decision, not a new write-side rule: `src/admin.js`'s Statement items tab renders a
  grey "missing" cell, via `textContent = 'missing'` plus a CSS class, whenever a Statement_Item key is
  absent from a period's `raw`, and never substitutes `0`).
- **400 / 404**: `createAuth`'s pattern-route matching (Component 19) rejects a symbol that fails
  `validSymbol` with 400 before the handler runs (Requirement 22.15); the handler itself returns 404 when
  the symbol has no saved Period_Records and is not in the Tracked_List (Requirement 22.16).
- `src/admin.js`'s Stock_Panel (opened at `admin.html#tracked/SYMBOL`, wired through the existing
  `hashchange` routing in Component 11, extended to recognise a second path segment) renders:
  - the header line (symbol, Market, Exchange, `"values in <currency>"`, source, `"N saved periods"` —
    Requirement 22.5);
  - an Annual/Quarterly toggle that filters which `periods` entries are shown (Requirement 22.6);
  - three tabs, Statement items / Metrics / Scores (Requirement 22.7), each built with `mountTable`-style
    rendering but column-per-period (not row-per-period) since the natural axis here is "line item ×
    period", so the Stock_Panel builds its own lightweight grid renderer (not `table-control.js`, which
    assumes one row per record) that still runs every shown period and item through the Requirement 22.13
    search filter and uses `textContent` exclusively (Requirement 13.1 applies here too);
  - the Statement items tab: one row per Statement_Item in the fixed order already defined by the capture's
    statement-type list (`lib/sources/yahoo-periods.js`'s existing per-type ordering), with a `"Reported N of M"`
    count per row and the grey "missing" cells described above (Requirement 22.8–22.9);
  - the Metrics tab: one row per metric of `data/metrics-catalog.json`, with its category, and per period
    the saved display value and its basis (`FY` or `TTM`, read from the period's `metrics`/`methods` data —
    Requirement 22.10);
  - the Scores tab: per period the saved score and its method (`hybrid`, `peer`, `fixed`), or
    `"not scored · <reason>"` when absent (Requirement 22.11);
  - a summary strip per period (period end, close price, captured/revised/re-scored times, and saved
    counts, Requirement 22.12);
  - the search box filtering the active tab's rows on every shown cell, case-insensitively
    (Requirement 22.13).
- Invalid or unknown symbol in the fragment (fails `validSymbol`, or has no saved periods and is not
  tracked) shows the "invalid or unknown" message with a Close button instead of the panel
  (Requirement 22.4).

### 18. Re-capture one stock (Requirement 23)

New route `POST /api/admin/stocks/:symbol/capture` (admin only, **Express only** — absent in `lambdaMode`,
so it 404s on Lambda through the same "simply not in the map" mechanism already used for
`POST /api/admin/capture/run`, Component 10):

```js
async function recapture(req, s) {
  const symbol = req.params.symbol; // upper-cased + Symbol_Rule-checked by createAuth already
  if (jobs.isRunning('capture')) return fail(409, 'A capture is already running');
  let rec; try { rec = await readKey(PROGRESS_KEY); } catch (e) { logErr('progress read', e); return fail(502, '...'); }
  if (isFresh(rec)) return fail(409, 'A capture is already running');
  if (!jobs.start('capture', { source: 'server', startedBy: s.email, symbol, progress: {} })) return fail(409, 'A capture is already running');
  try {
    const result = await withDeadline(
      captureJob.run({ source: 'server', startedBy: s.email, symbols: [symbol], timeBudgetMs: Infinity, trackedListOverride: [symbol] }),
      60000, 'Re-capture timed out'
    );
    return ok(toRecaptureResponse(result, symbol));
  } catch (e) {
    if (e.message === 'Re-capture timed out') return fail(504, 'Re-capture timed out');
    return fail(502, 'Re-capture failed');
  } finally { jobs.finish('capture'); }
}
```

- `captureJob.run` gains an optional explicit `symbols` override (bypassing `trackedList()`'s full build)
  so a Recapture runs `runCapture` over a one-element list, reusing every existing per-symbol mechanism
  (peer scoring, Progress_Record, Activity_Log, Run_Record) unchanged (Requirement 23.7).
- **No time budget**: `timeBudgetMs: Infinity` (or `Number.MAX_SAFE_INTEGER`, matching `capture.js`'s own
  `FOREVER_MS` constant) means the budget-abort branch in `runCapture`'s loop never triggers for a
  Recapture (Requirement 23.4); the route's own 60-second deadline (Requirement 23.3, 23.6) is enforced
  independently with a `Promise.race` against a timer, matching the `withTimeout` helper already used for
  Health_Checks (Component 8) but with a 60000 ms limit instead of 3000 ms.
- **Locking**: a Recapture claims the same `jobs.start('capture', ...)` slot a full Capture claims
  (Requirement 23.5) — the Job_Registry has one `capture` slot total, shared by "start full capture",
  "CLI heartbeat check", and "recapture one stock"; a full Capture or another Recapture already running
  (in this process, via `jobs.isRunning`, or in another process, via a non-stale Progress_Record) blocks a
  new Recapture with 409, exactly mirroring Property 6.
- **Timeout cleanup**: if the 60-second race loses, the route responds 504 immediately but the underlying
  `captureJob.run` promise keeps running detached; its own `.finally` still calls `jobs.finish('capture')`
  when the capture actually ends, so the slot is correctly released even though the HTTP response already
  went out (Requirement 23.6) — this mirrors the fire-and-forget pattern already used by `startCapture`
  (Component 7), just reached via a timeout instead of an immediate 202.
- The Run_Record written for a Recapture carries `source: 'server'`, `startedBy: s.email`, and a new
  `symbol` field holding the recaptured symbol (Requirement 23.8); `src/admin.js`'s run-history table shows
  such a run's `Source` cell as `"server (one stock)"` by checking for a `symbol` field on the Run_Record
  with exactly one `results` entry (Requirement 23.9).
- **Response shape** `{ ms, added, revised, rescored, unchanged, changes: [...] }` where `changes` is one
  `Change_Entry` per period field that differed between the saved record before the run and after it
  (`{ period, section: 'raw'|'metrics'|'scores', item, change: 'added'|'revised'|'re-scored', before, after }`; `section` tells a statement item from a metric or score of the same name, a reported value that changed is `revised`, a changed metric or score is `re-scored`, and every item of a period not saved before is `added` with `before` null), computed by diffing the
  `raw`/`metrics`/`scores` objects the handler already had before calling `captureJob.run` against the
  freshly saved records read back afterward (Requirement 23.10) — see Property 25 below for the exact
  diff rule.
- `src/admin.js`'s Stock_Panel renders the summary line (`"Re-captured KBANK.BK in 5.1 s · 1 period added
  · 1 revised · 2 re-scored · 6 unchanged"`, or `"No changes"` when `changes` is empty — Requirement 23.11),
  a paginated `Change_Entry` table at 25 rows per page using `mountTable` (Requirement 23.12), reloads the
  stock's saved data after the Recapture response arrives, disables the "Re-capture this stock" button
  while any Capture runs (Requirement 23.13, driven by the same Jobs-section polling that already disables
  the "Start capture now" button), and hides the button entirely when the Admin_Page detects Lambda mode
  (the same signal already used to hide/disable the Lambda-absent start-capture control — Requirement
  23.14).
- `createAuth`'s pattern-route Symbol_Rule check (Component 19) returns 400 before this handler runs for an
  invalid symbol (Requirement 23.15), so the handler itself never needs to re-validate `req.params.symbol`.

### 19. Route parameters in admin routes (Requirement 24)

`createAuth` (`lib/auth.js`) currently matches a request by building the exact key `` `${method} ${path}` ``
and looking it up in `ADMIN`/`SIGNED_IN`/`PUBLIC`. This design adds pattern matching **only to the merged
`ADMIN` map's caller-supplied entries** (the `adminRoutes` option), keeping the built-in
`/api/admin/users*` keys exactly as they are today (all exact, no `:param`):

```js
// lib/auth.js — pattern support, added next to the existing exact-key ADMIN lookup
const patternRoutes = []; // [{ method, regex, paramName, handler }], built once from adminRoutes keys containing ':'
for (const [k, h] of Object.entries(extraAdmin)) {
  const [method, p] = k.split(' ');
  if (p.includes(':')) {
    const paramName = p.match(/:(\w+)/)[1];
    const regex = new RegExp('^' + p.replace(/:(\w+)/, '([^/]+)') + '$');
    patternRoutes.push({ method, regex, paramName, handler: h });
  }
}

async function handle(req) {
  const key = `${req.method} ${req.path.replace(/\/+$/, '') || '/'}`;
  // ... existing PUBLIC / exact SIGNED_IN / exact ADMIN lookup first (exact key wins, Requirement 24.2) ...
  if (!PUBLIC[key] && !SIGNED_IN[key] && !ADMIN[key]) {
    const m = patternRoutes.find((r) => r.method === req.method && r.regex.test(req.path));
    if (m) {
      const raw = req.path.match(m.regex)[1];
      const symbol = decodeURIComponent(raw).toUpperCase();
      if (!validSymbol(symbol)) return err(400, 'Invalid symbol');
      if (unsafe(req.method) && !originAllowed(req)) return err(403, 'Request blocked: wrong origin.');
      const s = await loadSession(req);
      if (!s) return { ...err(401, 'signin required'), cookies: ... };
      if (!s.isAdmin) return err(403, 'Administrators only.');
      req.params = { ...(req.params || {}), [m.paramName]: symbol };
      return await m.handler(req, s);
    }
    return err(404, 'Not found');
  }
  // ... existing exact-key branch unchanged ...
}
```

- `validSymbol` is imported from `lib/api.js` (already exported as `{ createApi, validSymbol }`,
  Component 1), so `lib/auth.js` reuses the Symbol_Rule rather than duplicating its regex
  (Requirement 24.3–24.4; this is the same `/^[A-Z0-9.\-^=&]{1,15}$/` rule, applied after upper-casing).
- **Exact-key priority** (Requirement 24.2): the pattern table is only consulted when no exact key matched
  — a hypothetical exact registration of `GET /api/admin/stocks/AAPL` would win over the pattern
  `GET /api/admin/stocks/:symbol`, though no such exact key exists in this feature.
- **One path segment**: the pattern regex `[^/]+` for the `:symbol` capture matches exactly one segment, so
  `GET /api/admin/stocks/AAPL/capture` does not match `GET /api/admin/stocks/:symbol` (it matches the
  separately-registered `POST /api/admin/stocks/:symbol/capture` pattern instead, and only for `POST`) —
  Requirement 24.1, 24.5.
- **Order of checks preserved**: the Origin_Check, the 401 (no session), and the 403 (non-admin) checks run
  in the pattern branch in the same order and with the same status codes as the exact-key branch
  (Requirement 24.6); the 400 (Symbol_Rule) check runs first, before Origin_Check, session, or admin
  checks, consistent with "SHALL NOT call the handler" (Requirement 24.4) applying regardless of the
  caller's session state.
- Only `adminRoutes` entries are scanned for `:param` segments — `PUBLIC` and the built-in `SIGNED_IN`/`ADMIN`
  maps are untouched, so this is purely additive to the `adminRoutes` wiring already described in
  Component 1.

### Table mockups for review

The following mockups show the exact text and layout the Admin_Page is expected to render for
Requirements 18–23. These are for review before implementation; no visual design beyond plain tables and
text is implied.

**Jobs live line:**

```
Capture ● Running · started by kungdev.s@gmail.com · 10:12:41 (1 m 32 s)
Stock   KBANK.BK · TH (SET)  12 of 40  ███████░░░░░░░ 30%
Step    Scoring periods 3 of 9 (FY2024)
        Step time 4 s · Heartbeat 1 s ago · Time budget left 2 m 28 s
So far  11 ok · 0 failed · 87 periods written
Backtest ○ Idle
```

Steps in order: Fetching from Yahoo → Finding peers → Splitting periods → Scoring periods (n of m) →
Merging → Writing.

**Live activity log** (newest first, last 200 events, searchable): columns Time | Stock | Market | Step | Detail.

```
10:14:13 | KBANK.BK | TH | Scoring | FY2024 (3 of 9)
10:14:11 | KBANK.BK | TH | Peers   | 9 peers (Banks - Regional, industry)
10:14:09 | KBANK.BK | TH | Fetched | 4 FY + 5 Q, 38 line items
10:14:08 | BBL.BK   | TH | Wrote   | 2 periods (1 added, 1 re-scored), 7 unchanged
10:14:02 | BBL.BK   | TH | Scoring | 2025-Q3 (9 of 9)
10:13:40 | AMD      | US | Failed  | Yahoo returned 429 Too Many Requests
```

**Run history** (click row to open): Started | Source | By | Stocks | Markets | OK | Failed | Written | Duration | Resume

```
2026-12-03 10:12 | server            | kungdev.s@… | 40 | TH 18 · US 22 | 38 | 2 | 312 | 3 m 58 s | ADI
2026-12-03 09:40 | server (one stock)| kungdev.s@… |  1 | TH 1          |  1 | 0 |   2 | 6 s      | —
2026-12-02 19:07 | cli               | —           | 24 | TH 10 · US 14 | 24 | 0 | 243 | 4 m 00 s | ADI
```

**Run detail** (searchable, sortable, paged): # | Stock | Market | Status | Time | Periods found | Added |
Revised | Re-scored | Unchanged | Note. Example rows:

```
1 | KBANK.BK | TH | ✔ ok          | 5.1 s | 9 | 1 | 0 | 1 | 7 |
2 | BBL.BK   | TH | ✔ ok          | 3.8 s | 9 | 0 | 0 | 0 | 9 | nothing new
3 | AMD      | US | ✖ failed      | 1.2 s | — | — | — | — | — | Yahoo returned 429 Too Many Requests
4 | NVDA     | US | ✔ ok          | 6.0 s | 9 | 9 | 0 | 0 | 0 | first capture
5 | ADI      | US | ⏸ not reached | —     | — | — | — | — | — | time budget used; resumes here
```

Counts for failed and not-reached stocks show a dash, not 0.

Filter chips: All · OK · Failed · Not reached · Wrote something, and All markets · TH · US · Other.

**Tracked list** (row click opens stock panel): Symbol | Market | Exchange | Source | Fiscal years |
Quarters | Latest period | Last capture | Last result

```
KBANK.BK | TH | SET    | watchlist (2 users) | 4 | 5 | 2025-Q3 | 2026-12-03 10:14 | ✔ ok
BBL.BK   | TH | SET    | peer of KBANK.BK    | 4 | 5 | 2025-Q3 | 2026-12-03 10:14 | ✔ ok
NVDA     | US | NASDAQ | watchlist (1 user)  | — | — | —       | never            | —
AMD      | US | NASDAQ | peer of NVDA        | 4 | 5 | 2025-Q3 | 2026-12-02 19:07 | ✖ failed
```

Market filter: All · TH · US · Other. Count line: `"171 tracked · TH 63 · US 108"`.

**Saved periods table:** Symbol | Market | Fiscal years | Quarters | Latest period.

```
KBANK.BK | TH | 4 | 5 | 2025-Q3
AAPL     | US | 4 | 5 | 2025-Q4
```

**Stock panel header:**

```
KBANK.BK · TH · SET · values in THB · watchlist (2 users) · 9 saved periods   [Re-capture this stock] [× Close]
```

Annual/Quarterly toggle, tabs [Statement items] [Metrics] [Scores], search box.

**Summary strip:** columns FY2022 | FY2023 | FY2024 | FY2025; rows Period end, Close at end, Captured,
Revised, Re-scored, Saved.

```
Period end | 2022-12-31        | 2023-12-31        | 2024-12-31        | 2025-09-30
Close      | 142.50 THB        | 138.00 THB        | 151.75 THB        | 149.00 THB
Captured   | 2025-01-15 09:02  | 2025-01-15 09:02  | 2025-11-02 06:10  | 2026-01-14 06:40
Revised    | —                 | 2025-11-02 06:10  | 2025-11-02 06:10  | —
Re-scored  | 2026-01-14 06:40  | —                 | 2026-01-14 06:40  | 2026-01-14 06:40
Saved      | 34 items · 85 metrics · 78 scores | 34 items · 86 metrics · 79 scores | 34 items · 88 metrics · 80 scores | 30 items · 82 metrics · 74 scores
```

**Statement items tab:** Line item | Reported | FY2022..FY2025.

```
Total revenue | 4 of 4 | 128.9B | 135.0B | 141.6B | 145.2B
Inventory     | 3 of 4 | 2.1B   | 2.3B   | 2.4B   | missing
```

A grey *missing* cell means Yahoo did not report that line item for that period; the Admin_Page never
shows `0` in its place.

**Metrics tab:** Metric | Category | value · basis, per period.

```
ROE               | Profitability | 9.8% · FY  | 10.1% · FY  | 10.6% · FY  | 10.4% · TTM
EPS (Diluted)     | Per-share     | missing    | missing     | missing     | missing   (Thai statements do not report this field)
```

**Scores tab:** per period, score and method, or "not scored · reason".

```
ROE score           | 3.0 · hybrid
Revenue growth score | 4 · peer
Debt/Equity score    | 3 · fixed
Free cash flow score | not scored · no value
```

**After re-capture**, the Stock_Panel shows:

```
Re-captured KBANK.BK in 5.1 s · 1 period added · 1 revised · 2 re-scored · 6 unchanged
```

then a Change_Entry table, Period | Change | Item | Before | After, paged at 25 rows:

```
2025-Q4 | added   | —              | —      | new period (34 items)
FY2024  | revised | Total revenue  | 141.2B | 141.6B
FY2024  | re-scored | ROE score    | 3      | 4
```

The "Re-capture this stock" button is disabled with the tooltip/message "A capture is already running"
while any Capture runs, and is hidden entirely on the Lambda deployment.

**Market rule table:**

```
Symbol pattern                          | Market | Exchange shown                         | Currency
ends in .BK (KBANK.BK)                  | TH     | SET                                    | THB
no suffix (AAPL)                        | US     | NASDAQ / NYSE, from Yahoo              | USD
any other suffix (7203.T, 0700.HK, VOD.L)| Other | Tokyo, Hong Kong, London… from Yahoo   | the quote's currency
```

Today the tracked list holds only TH and US stocks because peer groups cover SET and US only. "Other"
appears only if a user stars a stock from another exchange. The exchange name is saved with each capture
result, so tables make no extra Yahoo call. The market filter and column use the same browser-side
search, sort and paging as the other tables.

## Correctness Properties (continued)

### Property 20: Market classification matches the symbol suffix rule

For any symbol string, `marketOf(symbol)` returns `TH` if and only if the upper-cased symbol ends in
`.BK`, `US` if and only if it has no dotted suffix, and `OTHER` for every other dotted suffix; the same
function applied to the same symbol always returns the same value, independent of which module calls it.

**Validates: Requirements 21.1**

### Property 21: Progress writes during a run are throttled to at most one per second per unchanged step

For any Capture run and any one-second window during which the current step does not change, at most one
write to `capture:progress` occurs for that window; a step change always produces a write regardless of
how recently the previous write happened.

**Validates: Requirements 18.2, 18.3**

### Property 22: Stock_Result counts are internally consistent with its status

For any Stock_Result, if `status` is `ok`, then `added + revised + rescored + unchanged` equals
`periodsFound`; if `status` is `failed` or `not-reached`, then `added`, `revised`, `rescored`, and
`unchanged` are all 0; for any run that ends because the time budget expired, every symbol of the Tracked
List positioned after the symbol in progress when the budget expired has `status: 'not-reached'` in that
run's `results`.

**Validates: Requirements 19.2, 19.4**

### Property 23: Per-run results are capped and the run history stays bounded

For any Capture run over a Tracked_List of any size, the stored `results` array has at most 500 entries,
every entry's `note` has at most 200 characters, and after the Run_Record is prepended, `capture:runs`
still holds at most 20 entries (extending Property 3 to the `results` field).

**Validates: Requirements 19.3, 19.4, 19.5**

### Property 24: Activity_Log is a bounded, newest-first ring buffer

For any sequence of Log_Events appended during one or more Capture runs, `capture:log` holds at most 200
events at all times, the events are ordered newest-first, every event's `detail` has at most 200
characters, and the buffer is empty immediately after a new run starts.

**Validates: Requirements 20.2, 20.3, 20.5**

### Property 25: Pattern routes match exactly one path segment and leave exact keys untouched

For any registered pattern key containing one `:param` segment, a request path matches it if and only if
the path has the same number of segments with the `:param` position holding any non-empty, slash-free
value; for any exact key registered in `ADMIN`, a request matching both the exact key and some pattern key
is dispatched to the exact key's handler.

**Validates: Requirements 24.1, 24.2, 24.5**

### Property 26: An invalid symbol in a pattern route is always rejected before the handler runs

For any request path matching a pattern route's shape but whose `:symbol` segment fails the Symbol_Rule
after upper-casing, the response status is 400 and the route's handler is never invoked, regardless of
the request's session state or Origin header.

**Validates: Requirements 24.3, 24.4**

### Property 27: The stock route never returns identity or secret data, and omits rather than zeroes missing values

For any response of `GET /api/admin/stocks/:symbol`, no field's value contains an `@` character, a token,
or a credential-shaped string, and for any period and any statement item, metric, or score Yahoo did not
report, the corresponding field is absent or null, never the number `0`.

**Validates: Requirements 22.17, 22.9, 13.2, 13.4**

### Property 28: Re-capture's reported changes equal the actual diff between before and after

For any stock and any set of saved periods before a Recapture, the `changes` list returned equals exactly
the set of `{ period, item }` pairs whose value differs between the saved record read before the run and
the saved record read after it, with `change` classified `added` for a period absent before and present
after, `revised` for a reported-value change, and `re-scored` for a derived-only change — matching the
`revisedAt`/`scoredAt` classification `mergePeriod` already applies.

**Validates: Requirements 23.10, 23.7**

### Property 29: A capture already running always blocks a start, a clear-resume, and a recapture

For any state where `jobs.isRunning('capture')` is true or a non-stale Progress_Record exists whose
`source` is not `server`, every one of `POST /api/admin/capture/run`, `POST /api/admin/capture/resume/clear`,
and `POST /api/admin/stocks/:symbol/capture` responds with 409 and performs no capture, no resume-point
write, and no Job_Registry change (extending Property 6 and Property 7 to the Recapture route).

**Validates: Requirements 23.5, 5.2, 5.3, 6.3**

### Property 30: Table search, sort, and filter chips compose without interference

For any rows, any set of active filter chips, any search text, and any sort column, applying the chip
filter then the search then the sort produces the same result as applying them in any other order, and
the final row set is exactly the subset of the original rows that passes every active chip and the search
text, ordered by the active sort.

**Validates: Requirements 17.2, 17.3, 17.6, 19.9, 21.6**

## Testing Strategy (continued)

- `test/capture-check.mjs` (further updated): property tests for Property 21 (progress write throttling,
  using a fake clock to assert write counts per simulated second) and Property 22 (Stock_Result count
  consistency and `not-reached` classification, generating random Tracked_Lists and random budget-expiry
  points).
- `test/capture-job-check.mjs` (further updated): property tests for Property 23 (results cap and note
  truncation, generating Tracked_Lists larger than 500) and Property 24 (Activity_Log ring-buffer bound and
  ordering, generating long random sequences of Log_Events across multiple simulated runs).
- New `test/market-check.mjs` (property-based, pure function, no I/O): Property 20, generating random
  symbol strings (with and without dotted suffixes, mixed case) and asserting `lib/market.js#marketOf`
  matches the stated rule, and that `lib/backtest/config.js#marketOf` returns the identical value for the
  same input (a metamorphic check between the two call sites).
- Updated `test/auth-check.mjs` (or `handler-check.mjs`): property tests for Property 25 (pattern vs exact
  key dispatch, generating random path segments and both styles of registered key) and Property 26 (bad
  symbols in a pattern route rejected with 400 before the handler runs, counting handler invocations).
- New `test/admin-stock-check.mjs`: property test for Property 27 (scanning full JSON responses generated
  from random Period_Records for credential-shaped substrings and for any `0` where a value was actually
  absent from `raw`), and example-based cases for 400 (invalid symbol) and 404 (unknown, untracked symbol).
- New `test/admin-recapture-check.mjs`: property test for Property 28 (diffing randomly generated
  before/after Period_Record pairs and asserting the `changes` list matches exactly), and example-based
  cases for 409 (capture already running), 504 (simulated slow capture past the 60s deadline using a fake
  clock, not a real 60-second wait), and 404 through the Lambda handler factory. Also covers Property 29
  with representative examples of each of the three blocked routes.
- Updated `test/table-control-check.mjs`: property test for Property 30 (filter-chip/search/sort
  commutativity), extending the existing `applyView` property tests with a `filters` option.
- Updated `test/admin-ui-check.mjs`: the Jobs_Live_Line and progress bar rendering from a fixture
  Step_Record, the Activity_Log table and its 3-second poll, the run-history Markets column and Run_Detail
  drill-down with its filter chips, the Tracked list's Market/Exchange/Last-result columns and market
  filter with count line, the Stock_Panel's three tabs, the Annual/Quarterly toggle, the grey "missing"
  cells (never `0`), and the Recapture flow (summary line, paged Change_Entry table, disabled/hidden
  button states) — all against the port-3100 Server, matching the existing suite's approach.

All new tests follow the same constraints as the existing suite: servers on spare ports (never 3000), no
real AWS change, no git commit, minimum 100 iterations per property test, and each tagged
`Feature: admin-console, Property N: <title>`.
