# Implementation Plan: Admin Console

## Overview

Implementation is JavaScript (CommonJS in `lib/`, ES modules in `test/*.mjs` and `src/`), matching the existing code. Each group writes the check first where a check can express the rule, then the code that satisfies it. The new admin route module is `lib/admin.js` (the design calls it `lib/admin-routes.js`; this plan uses the approved name `lib/admin.js`). Test suites that start a server use port 3100 (or a spare port for `admin-ui-check`), never port 3000. No git commit and no AWS change happen in any task.

## Tasks

- [x] 1. Capture history and progress
  - [x] 1.1 Write failing checks in `test/capture-check.mjs` for the status records
    - Use the in-memory fake store already used by the file. Call `runCapture` (and, once task 2.4 exists, `createCaptureJob.run`) with stubbed `buildFull`/`peersOf`.
    - Assert `capture:runs` holds the newest 20 Run_Records, newest first, after 25 runs.
    - Assert a Run_Record keeps at most 50 failures, each `{ symbol, error }` with `error.length <= 200`.
    - Assert `capture:progress` is written with `startedAt`, `index` 0, `total`, `symbol`, `source`, `heartbeatAt` before the first symbol, `index` rises strictly per symbol, and is `null` after a normal end and after an aborted run (a `buildFull` that throws a non-per-symbol error).
    - Assert the Run_Record carries `source` (`cli`, `server`, `lambda`) and `startedBy` only for `server`.
    - Assert `capture:last-run` has the same fields and the same single write as before.
    - Assert that a `store.put` failure on `capture:runs` or `capture:progress` is logged and the run's `done`/`failed`/`written` counts are unchanged.
    - _Requirements: 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11, 15.3_

  - [x] 1.2 Extend `lib/capture.js` so the checks in 1.1 pass
    - Add optional `onProgress(index, symbol)` to `runCapture`, called synchronously before each symbol after the time-budget check.
    - Add the record-writing helpers (`writeProgress`, `clearProgress`, `prependRun`) with exports `RUNS_KEY`, `PROGRESS_KEY`, `PROGRESS_TTL_SECONDS` (3600), `HEARTBEAT_STALE_MS` (180000). Write `capture:runs` with a 90-day TTL, trim to 20, truncate errors to 200 characters and failures to 50.
    - Clear the progress record in a `finally`. Wrap every record write in try/catch that logs `e.message` only.
    - Leave `captureSymbol`, `StoreError`, existing exports and the `capture:last-run` write unchanged.
    - **Property 3: Run_History never exceeds 20 entries and stays newest-first**
    - **Property 4: Failure list is bounded and truncated**
    - **Property 5: Progress_Record lifecycle brackets every run**
    - **Validates: Requirements 11.2, 11.4, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11**

- [x] 2. Shared capture setup and tracked sources
  - [x] 2.1 Write failing checks in `test/tracked-check.mjs` for `withSources`
    - Assert a symbol on 3 users' watchlists is labelled `watchlist (3 users)`.
    - Assert a peer-only symbol is labelled `peer of X` where X is the first watch-listed symbol (in iteration order) whose peer group holds it.
    - Assert the plain `buildTrackedList` return (array of symbols) is unchanged.
    - Assert no label or symbol contains `@` or any seeded email or display name.
    - **Property 9: Tracked_List responses carry no identity data**
    - **Validates: Requirements 7.2, 7.4, 13.2, 15.4**

  - [x] 2.2 Add `withSources` to `lib/tracked.js`
    - Add a `{ withSources }` option (or `buildTrackedListWithSources`) that returns the symbol array plus a `Map<symbol, source>` built during the existing scan of `store.users.list()` and the peer loop, with no extra Yahoo calls.
    - Count distinct users per symbol; attribute each newly seen peer to the current watched symbol; never read or return emails.
    - _Requirements: 7.1, 7.2, 7.4_

  - [x] 2.3 Add failing checks in `test/capture-check.mjs` for the shared capture job
    - Assert `createCaptureJob({ store }).run({ source, startedBy, onProgress, timeBudgetMs })` returns the `runCapture` result shape and writes the records from task 1.
    - Assert `trackedList()` returns a plain array and `trackedList({ withSources: true })` adds `source` and `lastCapture` per symbol.
    - Assert `lastCapture` is the maximum of `capturedAt`, `revisedAt`, `scoredAt` over the symbol's Period_Records, and `null` with none.
    - Spawn `scripts/capture.mjs` against a stub or test store and assert the summary line `capture: N done, N failed, N period(s) written, resume point saved|none`, exit code 1 on any failure, `capture failed: <message>` with exit 1 when it cannot start, `--budget-seconds=N` honoured, and `--list` writing nothing (including the status records).
    - _Requirements: 5.7, 7.3, 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8_

  - [x] 2.4 Create `lib/capture-job.js` and switch `scripts/capture.mjs` to it
    - Implement `createCaptureJob({ store, logger })` with `trackedList({ withSources })` and `run({ source, startedBy, onProgress, timeBudgetMs = 240000 })`, moving the `buildFull`, `peersOf`, `selectPeerGroup` and `createApi` setup out of `scripts/capture.mjs`.
    - `trackedList({ withSources: true })` also returns the per-symbol `lastCapture` (one `store.periods.list(symbol)` call per symbol, max of the three stamps) and the saved-period counts (`fiscalYearCount` for `kind === 'annual'`, `quarterCount` for `kind === 'quarterly'`, `latestPeriod`) for reuse by `lib/admin.js`.
    - `run` writes the Progress_Record, calls `runCapture` with `onProgress`, and prepends the Run_Record in a `finally`.
    - Reduce `scripts/capture.mjs` to argument parsing, calling the job, printing the same summary line and keeping the same exit codes; `--list` must not write to any table.
    - **Property 10: Saved-period counts match the Period_Table**
    - **Property 11: Last-capture date is the maximum of the three stamps**
    - **Validates: Requirements 4.1, 7.3, 11.1, 12.1, 12.2, 12.8**

  - [x] 2.5 Write property tests in new `test/capture-job-check.mjs`
    - Use an in-memory fake store and random synthetic Period_Records with random stamps.
    - **Property 10: Saved-period counts match the Period_Table**
    - **Property 11: Last-capture date is the maximum of the three stamps**
    - Tag each test `Feature: admin-console, Property N: <title>`, at least 100 iterations.
    - **Validates: Requirements 4.1, 4.3, 7.3**

- [x] 3. Job registry
  - [x] 3.1 Create `lib/jobs.js` and replace `backtestRunning` in `lib/api.js`
    - Implement `createJobRegistry()` with `start(name, info)` (returns false when the slot is held), `update`, `finish`, `isRunning`, `snapshot` for `capture` and `backtest`.
    - Change `createApi({ store, logger, fetchImpl, jobs })` so `checkBacktest` and `startBacktest` claim the `backtest` slot with `jobs.start` and release with `jobs.finish` in a `finally`; default to a private registry when `jobs` is not passed. Remove the module-level `backtestRunning`.
    - Keep the 409 status and the message `A backtest is already running` unchanged.
    - Run `test/backtest-api-check.mjs` and confirm it still passes unchanged.
    - **Property 15: A running backtest blocks a second start or check, independent of caller**
    - **Validates: Requirements 8.8, 8.9**

  - [x] 3.2 Write unit tests in new `test/jobs-check.mjs`
    - `start` twice returns true then false; `finish` frees the slot; `snapshot` returns a copy; a rejected `startBacktest` leaves the held entry unchanged and the slot is released after success and after a throw.
    - _Requirements: 8.8, 8.9_

- [x] 4. Admin API
  - [x] 4.1 Write failing `test/admin-api-check.mjs` first
    - Start its own server on port 3100 (never 3000) with test auth/sessions as `test/auth-api-check.mjs` does, and a fast stub capture.
    - Assert for every new route: 401 with no session, 403 for a non-admin session (and no state change), 200 for an admin.
    - Assert `GET /api/admin/system` shape: `health.dynamodb|cognito|yahoo` each `{ status, ms }`, a failing check (inject a failing dependency) reports `status: 'failed'` with `ok:false`-equivalent and a `reason`/`error` name, `dynamodb` has `host`, `port`, `local`, `tables` has six entries with `itemCount` (null plus error name on failure), `catalogVersion`, `serverStartedAt`, `nodeVersion`; no string in the body matches an email, key, token or cookie shape.
    - Assert `GET /api/admin/capture` returns `lastRun`, `resume`, `progress`, `runs` (at most 20), and `periods` with `fiscalYearCount`, `quarterCount`, `latestPeriod`; 502 with a plain message when the cache read fails.
    - Assert `GET /api/admin/tracked` returns `{ symbols: [{ symbol, source, lastCapture }], total }` with no email.
    - Assert `POST /api/admin/capture/run` returns 202 with `runId`, then `GET /api/admin/jobs` shows `capture` running with progress, and a second start returns 409; after the run ends `capture:progress` is null and `runs` has a record with `source: 'server'` and `startedBy`.
    - Assert a fresh CLI `capture:progress` record (`source: 'cli'`, recent `heartbeatAt`) makes start return 409 and `jobs` report running; a record older than 3 minutes reports `stale: true`, not running, and does not block start.
    - Assert `POST /api/admin/capture/resume/clear` returns 409 while running, 200 and `capture:resume` null when idle.
    - Assert `jobs` shows both `capture` and `backtest` entries (start a backtest through the existing route to see it running).
    - Assert a Lambda handler built with `lambdaMode` returns 404 for `POST /api/admin/capture/run` and 200 for the read routes.
    - Assert an unsafe request with a wrong `Origin` is rejected before any action, and a thrown handler error returns 500 `Internal server error`.
    - **Property 1: Non-administrators are always rejected**
    - **Property 2: Sessionless requests are always rejected**
    - **Property 6: A running Capture blocks a second start**
    - **Property 7: Clearing the resume point is blocked while a Capture runs**
    - **Property 8: Stale heartbeat implies not running**
    - **Validates: Requirements 1.2, 1.3, 1.4, 3.1, 3.6, 4.1, 4.4, 5.1, 5.2, 5.3, 5.4, 5.8, 6.2, 6.3, 6.5, 7.1, 8.1, 8.4, 8.5, 9.1, 9.3, 13.3, 13.5, 15.1**

  - [x] 4.2 Create `lib/admin.js`
    - Export `createAdminRoutes({ store, logger, jobs, captureJob, auth, lambdaMode })` returning the `'METHOD /path'` handler map: `GET /api/admin/system`, `GET /api/admin/capture`, `POST /api/admin/capture/run` (omitted when `lambdaMode`), `POST /api/admin/capture/resume/clear`, `GET /api/admin/jobs`, `GET /api/admin/tracked`.
    - System: run DynamoDB (`store.ping()`), Cognito (`DescribeUserPoolCommand`, `not configured` when auth is disabled) and Yahoo (uncached quote) checks with `Promise.allSettled` and a 3-second timeout race each; add table `ItemCount` per table with per-table failure isolation; add `catalogVersion`, `serverStartedAt`, `nodeVersion`. Return no secret or email.
    - Capture: read `capture:last-run`, `capture:resume`, `capture:progress`, `capture:runs` and saved-period counts; return 502 with a plain message for a cache failure and for a periods failure, independently.
    - Start: 409 if `jobs.isRunning('capture')` or a non-stale Progress_Record with `source !== 'server'`; otherwise claim the slot, call `captureJob.run` un-awaited with `source: 'server'`, `startedBy: s.email`, `onProgress` updating the registry, release the slot in `finally`, respond `202 { runId }` (`crypto.randomUUID()`).
    - Jobs: merge `jobs.snapshot` with the persisted Progress_Record; running only when `heartbeatAt` is within 3 minutes, else `stale: true`.
    - Clear: 409 while running, else `store.put('capture:resume', null)` and 200.
    - **Property 12: Health checks never exceed the timeout and degrade independently**
    - **Property 13: A table failure does not blank the table list**
    - **Property 14: Health and system responses carry no secrets**
    - **Validates: Requirements 3.1, 4.1, 5.1, 5.2, 5.3, 5.4, 5.10, 6.2, 6.3, 7.1, 7.2, 8.1, 8.4, 8.5, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.10, 13.2, 13.4, 13.6**

  - [x] 4.3 Add the `adminRoutes` option to `createAuth` in `lib/auth.js`
    - Accept `createAuth({ store, config, logger, clients, adminRoutes })` and merge it into the built-in `ADMIN` map (`{ ...builtIn, ...(adminRoutes || {}) }`), keeping `/api/admin/users*` and its status codes and messages unchanged.
    - Export the `ok`/`err` result helpers if `lib/admin.js` needs them; the existing 401/403, Origin_Check and 500 handling must apply to the merged routes with no new code path.
    - Run `test/auth-api-check.mjs` and confirm it still passes.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 10.6, 13.3, 13.5_

  - [x] 4.4 Wire `server.js` and `lambda/handler.js`
    - `server.js`: create one `createJobRegistry()`, pass it to `createApi` and to `createAdminRoutes`, build the capture job with `createCaptureJob({ store, logger })`, and pass `adminRoutes` to `createAuth`.
    - `lambda/handler.js`: build `createAdminRoutes({ ..., lambdaMode: true })` (read routes and resume/clear only; no start route) and pass it to `createAuth`. Make no `template.yaml` change.
    - Run `test/admin-api-check.mjs` and confirm it passes.
    - _Requirements: 1.1, 5.1, 5.8, 6.5, 8.8_

  - [x] 4.5 Update `test/handler-check.mjs`
    - Add cases: the new GET admin routes and `capture/resume/clear` answer through the Lambda handler for an admin session, `POST /api/admin/capture/run` returns 404, and non-admin and sessionless requests get 403 and 401.
    - _Requirements: 5.8, 6.5, 15.6_

  - [x] 4.6 Write property tests in new `test/health-check.mjs`
    - Mock DynamoDB, Cognito and Yahoo clients with injected delays and failures.
    - **Property 12: Health checks never exceed the timeout and degrade independently**
    - **Property 13: A table failure does not blank the table list**
    - **Property 14: Health and system responses carry no secrets**
    - **Validates: Requirements 9.2, 9.4, 9.6, 9.7, 9.10**

- [x] 5. Admin page
  - [x] 5.1 Write failing `test/admin-ui-check.mjs` first
    - Use `puppeteer-core` in the style of `test/backtest-ui-check.mjs`, starting its own server on a spare port (default 3101, never 3000) with a fast stub capture.
    - Assert the signed-out state (sign-in link or redirect to `index.html`) and the non-admin state (text "Administrators only", and no `/api/admin/*` request except the session check).
    - Assert an admin sees the five sections (system, capture, jobs, tracked, users), a link back to the Dashboard, the health rows, table list, catalog version, start time and node version, the capture last-run values and failure list, the 20-row run history, the saved-period columns with `0` and a dash for an empty symbol, and the tracked table with a dash for a never-captured symbol and the total.
    - Assert "no capture has run yet" with no records, and that a 502 shows its message in the capture section only.
    - Assert "Start capture now" is disabled while starting or running, the page polls every 3 seconds showing `symbol 12 of 40`, reloads capture status when the run ends, and the Jobs section polls at 3 seconds while running and 30 seconds otherwise; a stale progress record shows `stale (no heartbeat for more than 3 minutes)`.
    - Assert "Clear resume point" shows a confirm dialog before any request, and declining sends no request.
    - Assert a fixture error text such as `<img src=x onerror=...>` renders as literal text and creates no `img` element.
    - **Property 16: Admin-only rendering never parses server text as HTML**
    - **Validates: Requirements 1.5, 1.6, 2.3, 3.2, 3.3, 3.4, 3.5, 3.6, 4.2, 4.3, 5.5, 5.6, 5.9, 6.1, 6.4, 7.5, 7.6, 8.2, 8.3, 8.6, 8.7, 9.9, 13.1, 15.2**

  - [x] 5.2 Create `admin.html`, `src/admin.js` and the admin styles in `styles.css`
    - `admin.html`: same shell as `backtest.html`, a `<main>` with one `<section>` each for system, capture, jobs, tracked and users (the users section is an empty container for task 6.2), a Dashboard link, loads `src/admin.js` as a module.
    - `src/admin.js`: call `GET /api/auth/session` to choose signed-out, non-admin or admin state; for admins fetch each section once and render with `textContent` only. Capture section: last run, failures, resume point, 20-row history, saved-period table, "Start capture now" (disabled while starting or running) and "Clear resume point" (`confirm()` first, refresh and message after). Jobs section: state, start time, source, `symbol N of M`, stale label. Tracked section: table with total.
    - Polling: 3 seconds for the Jobs section while a job runs, else 30 seconds; 3-second capture polling only while the page's own capture runs, then one reload when it ends.
    - Add card, table and status styles to `styles.css` following the existing dashboard cards.
    - **Validates: Requirements 1.5, 1.6, 2.3, 3.2, 3.3, 3.4, 3.5, 3.6, 4.2, 4.3, 5.5, 5.6, 5.9, 6.1, 6.4, 7.5, 7.6, 8.2, 8.3, 8.6, 8.7, 9.9, 13.1**

  - [x] 5.3 Serve `admin.html` from `server.js`
    - Add `app.get('/admin.html', file('admin.html'))` next to the `backtest.html` route; `src/admin.js` and `src/admin-users.js` are covered by the existing `/src` static mount.
    - Run `test/admin-ui-check.mjs` and confirm it passes.
    - _Requirements: 1.7_

- [x] 6. Move user management to the Admin page
  - [x] 6.1 Update `test/auth-ui-check.mjs` first
    - Move the user-management assertions (invite form, user table with email/status/invited date, resend, disable, enable, delete with confirm, "You" on the own row) to `admin.html`.
    - Assert `index.html` has no `#users-panel` and no `#users-btn`; an admin sees an "Admin" link to `admin.html` in the account menu; a regular user has no Admin link and sees "Administrators only" on `admin.html`.
    - Keep the Account panel, watchlist and sign-out assertions unchanged.
    - _Requirements: 2.1, 2.2, 2.4, 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 15.5_

  - [x] 6.2 Extract `src/admin-users.js` and update the dashboard
    - Create `src/admin-users.js` with the users code moved out of `src/auth.js` (invite form, `loadUsers`, `userAction`, delete confirmation, "You" row), exporting `mount(container)`; all text via `textContent`; same routes `POST /api/admin/users`, `/api/admin/users/resend|disable|enable`, `DELETE /api/admin/users`.
    - `src/admin.js`: call `mount` on the users section once admin access is confirmed.
    - `src/auth.js` and `index.html`: remove `users-btn`, `users-panel`, `loadUsers`, `userAction` and the invite wiring; show an "Admin" link to `admin.html` in the old Users button position only when `this.me.isAdmin`.
    - Add any users-section styles to `styles.css`.
    - Run `test/auth-ui-check.mjs` and `test/admin-ui-check.mjs` and confirm both pass.
    - _Requirements: 2.1, 2.2, 2.4, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7_

- [x] 7. Documents
  - [x] 7.1 Update `test/docs-check.mjs` first
    - Assert `docs/requirements.md` routes table lists every new route (`GET /api/admin/system`, `GET /api/admin/capture`, `POST /api/admin/capture/run`, `POST /api/admin/capture/resume/clear`, `GET /api/admin/jobs`, `GET /api/admin/tracked`) with method, path and access rule, and lists `capture:runs` and `capture:progress` next to `capture:last-run` and `capture:resume`.
    - Assert README mentions the Admin page and the capture status records, and the quarterly-history and aws-deployment spec notes exist.
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 15.6_

  - [x] 7.2 Update `README.md`
    - Describe the Admin page, the status records written by `npm run capture`, and how an administrator is created.
    - _Requirements: 14.1_

  - [x] 7.3 Update `docs/requirements.md`
    - Add the new Admin_API routes to the routes table (method, path, admin-only access rule; note `capture/run` is Server-only) and add `capture:runs` and `capture:progress` to the cache keys.
    - _Requirements: 14.2, 14.3_

  - [x] 7.4 Add the spec notes
    - `.kiro/specs/quarterly-history/requirements.md`: append a dated amendment describing the `capture:runs` and `capture:progress` status records, the 20-run and 50-failure/200-character limits, and that `capture:last-run` is unchanged.
    - `.kiro/specs/aws-deployment/`: add a note (in its design or tasks file, whichever exists) that a later deploy needs the Lambda read routes of the Admin API and a capture trigger, and that this feature makes no `template.yaml` change.
    - Run `test/docs-check.mjs` and confirm it passes.
    - _Requirements: 14.4, 14.5_

- [x] 8. Final checkpoint
  - Start the server on port 3100 only (never touch port 3000), writing its log to `$env:TEMP`.
  - Run every suite against it, one log per suite in `$env:TEMP`: capture, tracked, admin-api, admin-ui, auth, auth-ui, handler, store, docs, metrics, browser, history, live-equality, and all `backtest-*` checks.
  - Stop the port-3100 server when done. Make no git commit and no AWS change.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 15.7, 15.8, 15.9_

- [x] 9. Table control (search, sort, pagination)
  - [x] 9.1 Write failing `test/table-control-check.mjs` first: Properties 17, 18 and 19 with fast-check on `applyView`; examples for number, text and date columns, empty values last in both directions, stable ties, page clamping, "Rows X–Y of N" numbers, and no match.
    - _Requirements: 17.2, 17.3, 17.4_
  - [x] 9.2 Create `src/table-control.js` (`applyView`, `mountTable`, `update`, per-id state) so 9.1 passes; text only via `textContent`.
    - _Requirements: 17.2, 17.3, 17.4, 17.5, 17.6, 17.8_

- [x] 10. Left menu and table controls on the Admin page
  - [x] 10.1 Extend `test/admin-ui-check.mjs` first: left menu (order, one section shown, `aria-current`, fragment on click, reload and back keep it, unknown fragment → System, keyboard Enter), 768 px viewport shows the tab row, tracked-list fixture of 60 rows: search narrows and resets to page 1, header sort with `aria-sort` and empty last, size 10/25/50/100, Previous/Next and "Rows X–Y of N", "No matching rows", state kept across a refresh and a section switch, System table sort only, hostile text literal; existing checks keep passing.
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 17.1, 17.4, 17.5, 17.8_
  - [x] 10.2 Implement in `admin.html`, `src/admin.js` and `styles.css`: the `#admin-menu` nav, `showSection` on load and `hashchange`, the grid and the 768 px tab row; switch the system, failures, run-history, saved-periods and tracked tables to `mountTable` (System sort only).
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 17.1, 17.5_
  - [x] 10.3 Users table on `mountTable` in `src/admin-users.js` (search, sort, paging) keeping `#users-body tr[data-email]` and the actions; extend `test/auth-ui-check.mjs` so an action still works after searching the Users table.
    - _Requirements: 17.1, 17.7_

- [x] 11. Documents and checkpoint
  - [x] 11.1 README Admin page section (left menu, search, sort, pagination) and `docs/requirements.md` Admin page paragraph; `docs-check` passes.
    - _Requirements: 14_
  - [x] 11.2 Run `table-control-check`, `admin-ui-check`, `auth-ui-check`, `admin-api-check`, `docs-check` and `auth-check` against servers on spare ports (never 3000), logs to `$env:TEMP`, stop the servers.
    - _Requirements: 15_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Checks are written before the code they test (1.1 before 1.2, 2.1 before 2.2, 4.1 before 4.2, 5.1 before 5.2, 6.1 before 6.2, 7.1 before 7.2).
- No two tasks that edit the same file share a wave.
- Property numbers refer to the Correctness Properties in `design.md`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1", "2.3"] },
    { "id": 3, "tasks": ["2.2", "3.1"] },
    { "id": 4, "tasks": ["2.4", "3.2", "4.1"] },
    { "id": 5, "tasks": ["2.5", "4.2", "4.3", "5.1", "7.1"] },
    { "id": 6, "tasks": ["4.4", "4.5", "4.6"] },
    { "id": 7, "tasks": ["5.2", "5.3", "6.1"] },
    { "id": 8, "tasks": ["6.2"] },
    { "id": 9, "tasks": ["7.2", "7.3", "7.4"] },
    { "id": 10, "tasks": ["8"] },
    { "id": 11, "tasks": ["9.1", "10.1"] },
    { "id": 12, "tasks": ["9.2"] },
    { "id": 13, "tasks": ["10.2"] },
    { "id": 14, "tasks": ["10.3"] },
    { "id": 15, "tasks": ["11.1"] },
    { "id": 16, "tasks": ["11.2"] }
  ]
}
```
