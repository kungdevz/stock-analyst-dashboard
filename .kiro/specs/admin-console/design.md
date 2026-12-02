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

### 1. `lib/auth.js` — `adminRoutes` option on `createAuth`

`createAuth({ store, config, logger, clients, adminRoutes })`. `adminRoutes` is an optional object shaped exactly like the existing `ADMIN` map (`'METHOD /path': handler(req, s)`), supplied by the caller (`server.js`, `lambda/handler.js`, or a test). `createAuth` merges it into the built-in `ADMIN` map:

```js
const ADMIN = { ...builtInAdminRoutes, ...(adminRoutes || {}) };
```

This keeps `/api/admin/users*` defined inside `lib/auth.js` (Requirement 10.6: unchanged), while the new routes are defined by their owning module and wired in by the caller — `lib/auth.js` itself does not need to know about `lib/capture-job.js`, `lib/jobs.js`, or `lib/tracked.js`. Every handler receives `(req, s)` where `s` is the loaded session (`s.email`, `s.isAdmin`), same as today's admin handlers.

Each handler returns `{ status, body }` using the same `ok()`/`err()` helpers already in the module (exported for this purpose, or re-implemented identically by the caller — the design re-exports them as `okResult`/`errResult` to avoid duplication: see "Error Handling").

The `owns(path)` predicate already matches `/api/admin/*`, so no change is needed there. The unsafe-method Origin_Check in `handle()` already runs before any `ADMIN` handler, satisfying Requirement 13.3.

### 2. `lib/capture-job.js` — shared capture setup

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

### 3. Tracked_List source labels (`lib/tracked.js` extension)

`buildTrackedList` already returns a flat array. The design adds a second, optional return shape used only by `lib/capture-job.js#trackedList({ withSources: true })`: alongside building the list, it also records, for each symbol, how it entered the list:

- For a watch-listed symbol: `watchlist (N users)`, where N is the count of distinct users whose `watchlist` contains it (computed while scanning `store.users.list()`, the same scan `readWatchlists` already performs).
- For a peer-only symbol: `peer of X`, where X is the first watch-listed symbol (in the iteration order `buildTrackedList` already uses) whose peer group introduced it. The existing loop already iterates watched symbols in order and adds unseen peers; attributing each newly-seen peer to the current watched symbol at the point it is first added requires no additional Yahoo calls.

This bookkeeping lives in `lib/tracked.js` itself (a `buildTrackedListWithSources` helper, or a `{ withSources }` option on `buildTrackedList` that additionally returns a `Map<symbol, source>`), because it is a pure function of the same data `buildTrackedList` already computes. `lib/capture-job.js` calls it and merges in the last-capture date.

### 4. Last capture date per symbol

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

### 6. `lib/jobs.js` — Job_Registry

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

### 7. Admin routes (all in `lib/auth.js`'s merged `ADMIN` map via `adminRoutes`)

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

### 8. Health checks (`GET /api/admin/system`)

Three checks run with `Promise.allSettled` plus a 3-second timeout race per check (`Promise.race([check(), timeout(3000)])`):

- **DynamoDB**: `store.ping()` (already a cheap `ListTablesCommand` with `Limit: 1`), timed. Reports `{ status, ms, error? }` plus, outside the timed check, `{ host, port, local }` derived from the endpoint `lib/store.js` already resolves (`store.local`, parsed from `process.env.DYNAMODB_ENDPOINT`), or `{ host: 'AWS', local: false }` when not local.
- **Cognito**: a cheap authenticated call through the existing auth config — `DescribeUserPoolCommand({ UserPoolId })` (no secrets in the response actually used; only `{ status, ms }` is kept). Reuses the Cognito client already built by `lib/auth.js`'s `awsClients(config)`; the admin-routes module receives the `auth` instance (or just its Cognito client) as a dependency so it does not re-derive config. If auth is disabled (`auth.enabled === false`), this check reports `{ status: 'failed', error: 'not configured' }` without a network call.
- **Yahoo**: a small, uncached quote request (e.g. `fetchChart('AAPL', '1d')`-equivalent, or the existing `quotes()` route function's underlying fetch), bypassing `store.cached` so the health check always reflects live reachability. Reports `{ status, ms, error? }`.

Table item counts: for each of `cache`, `snapshots`, `sessions`, `users`, `periods`, `backtests` (from `store.tables`), call `DescribeTableCommand` and read `Table.ItemCount` (an approximate, periodically-updated count — acceptable per Requirement 9.6's wording "approximate"). A per-table failure yields `{ name, itemCount: null, error: e.name }` and does not stop the other tables (Requirement 9.7).

Nothing in this route ever includes `accessKeyId`, `secretAccessKey`, tokens, cookie values, the Cognito client secret, or an email address (Requirement 9.10) — every field returned is a status enum, a count, a timestamp, or a version string.

### 9. Page structure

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

### 10. Lambda parity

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
