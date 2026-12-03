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

- [x] 12. Shared market rule
  - [x] 12.1 Write failing `test/market-check.mjs` first
    - fast-check over random symbols (mixed case, with and without dotted suffixes): `.BK` gives `TH`, no suffix gives `US`, any other suffix gives `OTHER`; empty gives `null`.
    - Assert `lib/backtest/config.js` `marketOf` returns the identical value for the same input.
    - **Property 20: Market classification matches the symbol suffix rule**
    - **Validates: Requirements 21.1**

  - [x] 12.2 Create `lib/market.js` and re-export it from `lib/backtest/config.js`
    - Move `marketOf` into `lib/market.js` with the same rule; `lib/backtest/config.js` imports it and keeps exporting `marketOf` so existing callers are unchanged.
    - Run `test/market-check.mjs` and the existing backtest config checks.
    - _Requirements: 21.1_

- [x] 13. Step progress, per-stock results and log events in `lib/capture.js`
  - [x] 13.1 Add failing checks to `test/capture-check.mjs`
    - Assert `captureSymbol` calls `onStep` in the order `fetching`, `peers`, `splitting`, `scoring` (once per period with `periodIndex`, `periodTotal`, `periodName`), `merging`, `writing`, and that omitting `onStep` changes nothing.
    - Assert `runCapture` returns one Stock_Result per Tracked_List symbol (`symbol`, `market`, `exchange`, `status`, `ms`, `periodsFound`, `added`, `revised`, `rescored`, `unchanged`, `note`); `ok` counts sum to `periodsFound`; a per-symbol throw gives `failed` with a note of at most 200 characters and zero counts; symbols after a budget stop get `not-reached`.
    - Assert `onLog` is called once per step detail and once per stock result, and a throwing `onStep` or `onLog` never changes the done, failed or written counts.
    - Assert, with a fake clock, that progress writes for an unchanged step happen at most once per second and a step change always writes.
    - **Property 21: Progress writes during a run are throttled to at most one per second per unchanged step**
    - **Property 22: Stock_Result counts are internally consistent with its status**
    - **Validates: Requirements 18.1, 18.2, 18.3, 18.5, 19.1, 19.2, 19.4, 20.1, 25.5**

  - [x] 13.2 Extend `lib/capture.js` so the checks in 13.1 pass
    - Add the optional `onStep(step, info)` to `captureSymbol` and export `CAPTURE_STEPS`; classify each period merge as added, revised, rescored or unchanged.
    - In `runCapture`, pass `onStep` and a new `onLog(event)` through, build the `results` array (including `not-reached` entries after a budget stop), cut each `note` to 200 characters, and add `results` to the returned value.
    - Keep `StoreError`, existing exports and the `capture:last-run` write unchanged.
    - **Validates: Requirements 18.1, 18.5, 19.1, 19.2, 19.4, 20.1, 21.2**
    - _Requirements: 18.1, 19.1, 19.2, 20.1_

- [x] 14. Capture job: step fields, results, Exchange, log and one-stock runs
  - [x] 14.1 Add failing checks to `test/capture-job-check.mjs`
    - Assert the Progress_Record holds `step`, `stepStartedAt`, `market`, `exchange`, `periodIndex`, `periodTotal`, `periodName`, `okCount`, `failedCount`, `writtenCount` and `budgetLeftMs`, and that a failing progress write is logged without changing counts.
    - Assert the Run_Record `results` list is capped at 500 and the history stays at 20 records, including `results`.
    - Assert `capture:log` is emptied when a run starts, holds at most 200 newest-first events with `detail` of at most 200 characters, has a TTL of at most one day, and a failing log write does not stop the run.
    - Assert Exchange comes from `fullExchangeName`, else `exchangeName`, else `null`, with no extra Yahoo call.
    - Assert `run({ symbols: [s], timeBudgetMs: Infinity })` captures only that symbol and writes a Run_Record with `symbol` and `source: 'server'`.
    - **Property 23: Per-run results are capped and the run history stays bounded**
    - **Property 24: Activity_Log is a bounded, newest-first ring buffer**
    - **Validates: Requirements 18.2, 18.4, 18.5, 19.3, 19.4, 19.5, 19.6, 20.2, 20.3, 20.4, 20.5, 20.10, 21.2, 21.3, 23.4, 23.7, 23.8, 25.6**

  - [x] 14.2 Extend `lib/capture-job.js` so the checks in 14.1 pass
    - Merge the Step_Record into `capture:progress` with the one-write-per-second throttle for an unchanged step; heartbeat keeps its per-symbol write.
    - Store `results` (cap 500) and, for a one-stock run, `symbol` on the Run_Record; save `exchange` from the already fetched quote on the Stock_Result and Period_Records.
    - Buffer Log_Events and flush them to `capture:log` (newest 200, TTL 86400) on the shared throttle; reset the log at run start; write the log in the CLI path too.
    - Accept `symbols` and `timeBudgetMs: Infinity` in `run`, and extend `trackedList({ withSources: true })` with `market`, `exchange` and `lastResult` (from the newest Run_Record that has `results`).
    - **Validates: Requirements 18.2, 18.3, 18.4, 19.1, 19.3, 19.6, 20.1, 20.2, 20.3, 20.4, 20.9, 21.2, 21.8, 23.4, 23.7, 23.8**
    - _Requirements: 18.2, 19.3, 20.4, 21.2, 21.8, 23.7_

  - [x] 14.3 Add `--symbol=SYM` to `scripts/capture.mjs` (requested addition, not in Requirements 1–25)
    - `npm run capture -- --symbol=KBANK.BK` upper-cases the symbol, checks it against the Symbol_Rule, and calls `job.run({ source: 'cli', symbols: [symbol], timeBudgetMs: Infinity })`. An invalid symbol prints `capture failed: invalid symbol ...` and exits 1; a failed stock exits 1.
    - Checks in `test/capture-check.mjs` (CLI section); README and `docs/requirements.md` list the option. No AWS or `template.yaml` change.
    - _Requirements: 23.4, 23.7, 23.8 (same one-stock run as the Admin page)_

- [x] 15. Route parameters in `createAuth`
  - [x] 15.1 Add failing checks (in the offline `test/auth-routes-check.mjs`, which drives `createAuth` with a stubbed token verifier; the end-to-end `test/auth-check.mjs` cannot reach the pattern routes until task 16 registers them)
    - Register pattern keys such as `GET /api/admin/stocks/:symbol` and `POST /api/admin/stocks/:symbol/capture` through `adminRoutes`.
    - Assert a pattern matches exactly one non-empty segment, an exact key wins over a pattern, the symbol is upper-cased and passed as `req.params.symbol`, and 401, 403 and the Origin_Check behave as for exact keys.
    - Assert a symbol that fails the Symbol_Rule gets 400 and the handler is never called, whatever the session.
    - **Property 25: Pattern routes match exactly one path segment and leave exact keys untouched**
    - **Property 26: An invalid symbol in a pattern route is always rejected before the handler runs**
    - **Validates: Requirements 24.1, 24.2, 24.3, 24.4, 24.5, 24.6, 25.7**

  - [x] 15.2 Add pattern matching to `lib/auth.js`
    - Build pattern routes once from `adminRoutes` keys that contain `:symbol`; consult them only when no exact key matches; import `validSymbol` from `lib/api.js`.
    - Check order in the pattern branch: Symbol_Rule (400), Origin_Check, session (401), admin (403), then call the handler with `req.params.symbol`.
    - Run `test/auth-check.mjs` and `test/auth-api-check.mjs` and confirm both pass.
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.5, 24.6_

- [x] 16. Admin API: activity log, stock data and re-capture
  - [x] 16.1 Write failing `test/admin-stock-check.mjs` first
    - Cover the stock route with a fake store and random Period_Records: response shape, `periods` sorted by `periodEnd`, 400 for an invalid symbol, 404 for a symbol with no periods that is not tracked, no `@`, token or credential-shaped string, and an unreported item is absent or `null`, never `0`.
    - **Property 27: The stock route never returns identity or secret data, and omits rather than zeroes missing values**
    - **Validates: Requirements 22.9, 22.14, 22.15, 22.16, 22.17, 25.8**

  - [x] 16.2 Write failing `test/admin-recapture-check.mjs` first
    - Generate random before and after Period_Record pairs and assert `changes` equals the exact set of differing `{ period, item }` pairs with `added`, `revised` or `re-scored` classification, plus the added, revised, rescored and unchanged counts and `ms`.
    - Assert 409 while a capture runs (Job_Registry or fresh foreign Progress_Record), 400 for an invalid symbol, 504 `Re-capture timed out` with a fake clock and slot release when the run ends, and 404 through the Lambda handler factory.
    - Assert start, clear-resume and re-capture all answer 409 and change nothing while a capture runs.
    - **Property 28: Re-capture's reported changes equal the actual diff between before and after**
    - **Property 29: A capture already running always blocks a start, a clear-resume, and a recapture**
    - **Validates: Requirements 5.2, 5.3, 6.3, 23.3, 23.5, 23.6, 23.10, 23.14, 23.15, 25.8**

  - [x] 16.3 Extend `test/admin-api-check.mjs` first
    - Assert `GET /api/admin/capture/log` returns `{ events }` newest first with 401 and 403 guards and no secret.
    - Assert `GET /api/admin/jobs` passes the Step_Record fields through, and `GET /api/admin/tracked` rows hold `symbol`, `market`, `exchange`, `source`, `fiscalYearCount`, `quarterCount`, `latestPeriod`, `lastCapture` and `lastResult` with no email.
    - Assert the stock and re-capture routes return 401, 403, 400, 404 and 200 as specified, and that no response contains a secret.
    - **Validates: Requirements 18.4, 20.6, 21.5, 21.8, 22.14, 23.2, 25.8**

  - [x] 16.4 Add the log, stock and tracked extensions to `lib/admin.js`
    - Add `GET /api/admin/capture/log` (both Express and Lambda), `GET /api/admin/stocks/:symbol` (both) built from `store.periods.list`, `trackedList` and `lib/market.js`, and pass Step_Record fields through `GET /api/admin/jobs`.
    - Extend the `GET /api/admin/tracked` rows with `market`, `exchange`, `fiscalYearCount`, `quarterCount`, `latestPeriod` and `lastResult`, and keep the response free of emails.
    - Add `market` to each row of the `periods` list in `GET /api/admin/capture`.
    - **Validates: Requirements 18.4, 20.6, 21.4, 21.5, 21.8, 22.14, 22.15, 22.16, 22.17**
    - _Requirements: 20.6, 21.5, 21.8, 22.14, 22.15, 22.16, 22.17_

  - [x] 16.5 Add `POST /api/admin/stocks/:symbol/capture` to `lib/admin.js`
    - Claim the shared `capture` slot, return 409 on a running or fresh foreign capture, run `captureJob.run({ symbols: [symbol], timeBudgetMs: Infinity })` under a 60-second deadline, and answer 504 `Re-capture timed out` while releasing the slot when the run ends.
    - Read the saved periods before and after the run and return `{ ms, added, revised, rescored, unchanged, changes }`; omit the route when `lambdaMode` is true.
    - Run `test/admin-recapture-check.mjs`, `test/admin-stock-check.mjs` and `test/admin-api-check.mjs` and confirm they pass.
    - _Requirements: 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.10, 23.14, 23.15_

  - [x] 16.6 Update `test/handler-check.mjs`
    - Assert through the Lambda handler that the log and stock GET routes answer for an admin session, `POST /api/admin/stocks/:symbol/capture` returns 404, and non-admin and sessionless requests get 403 and 401.
    - _Requirements: 20.6, 22.14, 23.14, 25.8_

- [x] 17. Table filter chips
  - [x] 17.1 Extend `test/table-control-check.mjs` first
    - Add a `filters` option to the `applyView` checks: chip predicates, search and sort give the same rows in any order of application, and the result is exactly the rows that pass every chip and the search, in the active sort.
    - **Property 30: Table search, sort, and filter chips compose without interference**
    - **Validates: Requirements 17.2, 17.3, 17.6, 19.9, 21.6**

  - [x] 17.2 Add chip filters to `src/table-control.js`
    - Accept `filters: [{ id, label, test(row) }]` groups in `applyView` and `mountTable`, render the chips with `aria-pressed`, keep the active chip per table `id` in the existing state map, and reset to page 1 on change.
    - Expose the filtered row list so callers can build a count line; text only via `textContent`.
    - _Requirements: 17.5, 17.6, 17.8, 19.9, 21.6_

- [x] 18. Admin page: live view, run detail, tracked list and stock panel
  - [x] 18.1 Extend `test/admin-ui-check.mjs` first
    - Use a fixture Step_Record and assert the Jobs live line text, the progress bar fill and the position-only fallback when no step fields exist; assert the Activity_Log table, its search and its 3-second poll while a capture runs.
    - Assert the run history columns Source (including `server (one stock)`), By, Stocks, Markets, OK, Failed, Written, Duration and Resume; selecting a run opens the Run_Detail with its chips (All, OK, Failed, Not reached, Wrote something; All markets, TH, US, Other) and shows `No per-stock results for this run` for an old record.
    - Assert the Tracked list columns, market chips, the count line `171 tracked · TH 63 · US 108` that follows chip and search, the Last result column, and the saved-periods Market column.
    - Assert `#tracked/SYMBOL` opens the Stock_Panel (also on reload and back), Close returns to `#tracked`, the invalid symbol message, the header text, Annual and Quarterly toggle, three tabs, grey `missing` cells that never show 0, the summary strip, and the panel search.
    - Assert the re-capture button, its summary line (`Re-captured KBANK.BK in 5.1 s · …` or `No changes`), the Change_Entry table at 25 rows per page, a disabled button while a capture runs, and the button hidden in Lambda mode; assert hostile text stays literal.
    - **Validates: Requirements 18.6, 18.7, 18.8, 19.7, 19.8, 19.9, 19.10, 20.7, 20.8, 21.4, 21.5, 21.6, 21.7, 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10, 22.11, 22.12, 22.13, 23.1, 23.9, 23.11, 23.12, 23.13, 23.14, 25.9**

  - [x] 18.2 Add the containers and styles in `admin.html` and `styles.css`
    - Add the progress bar and live-line container, the activity-log container in the Jobs section, the run-detail container, the stock panel container with the toggle, tabs, summary strip and re-capture area, and the chip, bar and `missing` cell styles.
    - _Requirements: 18.6, 19.8, 20.7, 22.1, 22.7_

  - [x] 18.3 Jobs live line and activity log in `src/admin.js`
    - Render the Jobs_Live_Line and bar from the Step_Record (symbol, market and exchange, position, step with period position and name, step time, heartbeat age, budget left, ok, failed and written counts); fall back to `symbol N of M` with no step fields.
    - Render the Activity_Log with `mountTable` (Time, Stock, Market, Step, Detail), poll `GET /api/admin/capture/log` every 3 seconds while a capture runs, and show Market as `Other` for `OTHER`.
    - _Requirements: 18.6, 18.7, 18.8, 20.7, 20.8, 21.4_

  - [x] 18.4 Run history Markets column and run detail in `src/admin.js`
    - Add Source (including `server (one stock)`), By and Markets (counted from `results`) to the run history table; selecting a row opens the Run_Detail table with `mountTable` and the status and market chips.
    - Show `No per-stock results for this run` when `results` is absent.
    - _Requirements: 19.7, 19.8, 19.9, 19.10, 21.4, 23.9_

  - [x] 18.5 Tracked list and saved-periods tables in `src/admin.js`
    - Tracked list columns Symbol, Market, Exchange, Source, Fiscal years, Quarters, Latest period, Last capture, Last result; market chips All, TH, US, Other; the count line that follows chip and search; dash for unknown exchange or never captured.
    - Add the Market column to the saved-periods table; row click sets `#tracked/SYMBOL`.
    - _Requirements: 21.3, 21.4, 21.5, 21.6, 21.7, 21.8, 22.1_

  - [x] 18.6 Stock panel in new `src/admin-stock.js`, wired from `src/admin.js`
    - Extend the hash routing in `src/admin.js` for `#tracked/SYMBOL` (load, `hashchange`, Close back to `#tracked`) and mount the panel from `src/admin-stock.js` with data from `GET /api/admin/stocks/:symbol`.
    - Header, Annual and Quarterly toggle, tabs Statement items (with `Reported N of M` and grey `missing` cells, never 0), Metrics (category, value and basis from `data/metrics-catalog.json`), Scores (score and method, or `not scored · <reason>`), the per-period summary strip and the panel search; invalid or unknown symbol shows the message and Close.
    - All text through `textContent`.
    - _Requirements: 22.1, 22.2, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10, 22.11, 22.12, 22.13_

  - [x] 18.7 Re-capture in `src/admin-stock.js`
    - Add the "Re-capture this stock" button; disable it with `A capture is already running` while any capture runs (from the Jobs polling), hide it in Lambda mode, and on response show the summary line or `No changes`, the Change_Entry table at 25 rows per page, and reload the saved data.
    - Run `test/admin-ui-check.mjs` and `test/table-control-check.mjs` and confirm both pass.
    - _Requirements: 23.1, 23.9, 23.11, 23.12, 23.13, 23.14_

- [ ] 19. Documents for Requirements 18 to 24
  - [ ] 19.1 Extend `test/docs-check.mjs` first
    - Assert README text for step progress, per-stock results, the activity log, the Market column, the Stock panel and re-capture.
    - Assert `docs/requirements.md` lists `GET /api/admin/capture/log`, `GET /api/admin/stocks/:symbol` (admin only), `POST /api/admin/stocks/:symbol/capture` (admin only, Server only) and the cache key `capture:log`.
    - Assert an `aws-deployment` note about the Lambda read routes for the stock panel and log, with re-capture Server-only.
    - _Requirements: 25.1, 25.2, 25.3, 25.4, 25.10_

  - [ ] 19.2 Update `README.md`
    - In the Admin page section describe step progress, per-stock run results, the activity log, the Market column, the Stock panel and re-capture.
    - _Requirements: 25.1_

  - [ ] 19.3 Update `docs/requirements.md`
    - Add the three routes to the routes table with method, path and access rule, and add `capture:log` next to the other capture keys.
    - _Requirements: 25.2, 25.3_

  - [ ] 19.4 Add the `aws-deployment` note
    - In `.kiro/specs/aws-deployment/` add a note that a later deploy needs the Lambda read routes for the stock panel and the activity log, that re-capture stays Server-only, and that no `template.yaml` change is made.
    - Run `test/docs-check.mjs` and confirm it passes.
    - _Requirements: 25.4_

- [ ] 20. Final checkpoint for Requirements 18 to 25
  - Start servers only on spare ports (3100 or higher, never 3000), writing logs to `$env:TEMP`.
  - Run every suite, one log per suite: `market-check`, `capture-check`, `capture-job-check`, `auth-check`, `auth-api-check`, `admin-api-check`, `admin-stock-check`, `admin-recapture-check`, `handler-check`, `table-control-check`, `admin-ui-check`, `auth-ui-check`, `docs-check`, and the earlier suites (tracked, jobs, health, store, metrics, browser, history, live-equality, all `backtest-*` checks).
  - Stop every server started. Make no git commit and no AWS change.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 25.11, 25.12, 25.13_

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
    { "id": 16, "tasks": ["11.2"] },
    { "id": 17, "tasks": ["12.1", "13.1", "14.1", "15.1", "16.1", "16.2", "16.3", "16.6", "17.1", "18.1", "19.1"] },
    { "id": 18, "tasks": ["12.2", "15.2", "17.2", "19.2", "19.3", "19.4"] },
    { "id": 19, "tasks": ["13.2", "18.2"] },
    { "id": 20, "tasks": ["14.2"] },
    { "id": 21, "tasks": ["16.4"] },
    { "id": 22, "tasks": ["16.5"] },
    { "id": 23, "tasks": ["18.3"] },
    { "id": 24, "tasks": ["18.4"] },
    { "id": 25, "tasks": ["18.5"] },
    { "id": 26, "tasks": ["18.6"] },
    { "id": 27, "tasks": ["18.7"] },
    { "id": 28, "tasks": ["20"] }
  ]
}
```
