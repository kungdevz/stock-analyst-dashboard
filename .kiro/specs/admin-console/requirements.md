# Requirements Document

## Introduction

The Admin Console is a new page, `admin.html`, for administrators of the Stock Analyst Dashboard. The page gathers five areas in one place: data capture status and actions, the list of tracked symbols, running jobs, system health, and user management.

Today the data capture (`lib/capture.js` `runCapture`, started by `npm run capture` through `scripts/capture.mjs`) leaves only two records in the cache table: `capture:last-run` (counts) and `capture:resume`. Failures appear only in the value returned to the caller, and there is no run history and no progress. The user management panel (`#users-panel` in `src/auth.js`) lives in a side panel of the dashboard. The backtest "running" flag lives in memory in `lib/api.js` (`backtestRunning`).

This feature adds:

- The Admin Page, linked from the dashboard account menu, with the user management moved onto the page.
- New admin routes under `/api/admin/*`, all guarded by the existing `ADMIN` route map in `lib/auth.js` (Cognito group `admin`).
- Capture status records in the existing cache table (`capture:runs`, `capture:progress`). No new table is created.
- A shared capture setup (`lib/capture-job.js`) used by the CLI, the local server, and later the capture Lambda.
- A shared Job_Registry that replaces the in-memory `backtestRunning` flag.
- Updated documents and tests.

Scope limits: no real AWS resource is changed, no `template.yaml` change is made, and the Lambda start-capture action is not built (the Lambda route returns 404 until a later deploy). The page follows the visual style of the existing dashboard cards and tables.

## Glossary

- **Admin_Console**: The feature as a whole: the Admin_Page, the Admin_API, and the supporting records and modules.
- **Admin_Page**: The static page `admin.html` and its script, served to signed-in users and usable only by administrators.
- **Admin_API**: The routes under `/api/admin/*`, handled by `lib/auth.js` through the `ADMIN` route map.
- **Administrator**: A signed-in user whose session belongs to the Cognito group `admin`.
- **Dashboard**: The main page `index.html`.
- **Account_Menu**: The account bar of the Dashboard rendered by `src/auth.js`, holding the Account, Users, and Sign out buttons.
- **Server**: The local Express server (`server.js`).
- **Lambda_Handler**: The AWS Lambda entry point (`lambda/handler.js`).
- **Cache_Table**: The existing DynamoDB cache table (keys `pk` and `sk`, accessed through `store.get` and `store.put`).
- **Capture**: One run of `runCapture` in `lib/capture.js` over the Tracked_List.
- **Capture_Job_Module**: The new module `lib/capture-job.js` holding the shared Capture setup (store, API, peer selector, tracked list, and the call to `runCapture`).
- **Capture_CLI**: The command `npm run capture` (`scripts/capture.mjs`).
- **Capture_Source**: The origin of a Capture: `cli`, `server`, or `lambda`.
- **Tracked_List**: The list built by `buildTrackedList` in `lib/tracked.js`: every watchlist symbol plus the members of each symbol's peer group.
- **Run_Record**: One entry in `capture:runs`.
- **Run_History**: The Cache_Table record `capture:runs`, holding the newest 20 Run_Records.
- **Progress_Record**: The Cache_Table record `capture:progress` with fields `startedAt`, `index`, `total`, `symbol`, `source`, and `heartbeatAt`.
- **Heartbeat**: An update of `heartbeatAt` in the Progress_Record while a Capture runs.
- **Stale_Capture**: A Progress_Record whose `heartbeatAt` is older than 3 minutes.
- **Resume_Point**: The Cache_Table record `capture:resume`.
- **Last_Run_Record**: The Cache_Table record `capture:last-run`.
- **Job_Registry**: The new in-process module that tracks the running Capture and the running backtest, one of each, with start time and progress.
- **Job**: A Capture or a backtest tracked by the Job_Registry.
- **Health_Check**: A probe of one dependency (DynamoDB, Cognito, Yahoo) returning status and response time.
- **Health_Timeout**: 3 seconds, the longest time a Health_Check waits for an answer.
- **Period_Table**: The existing DynamoDB table of saved Period_Records, keyed by `symbol` and `period`.
- **Catalog_Version**: The value `CATALOG_VERSION` exported by `lib/backtest/index.js`.
- **Origin_Check**: The existing check in `lib/auth.js` that rejects an unsafe request (any method other than GET, HEAD, OPTIONS) whose `Origin` header does not match the site.

## Requirements

### Requirement 1: Administrator-only access

**User Story:** As the site owner, I want every Admin Console route to be limited to administrators, so that no other user can see operational data or run actions.

#### Acceptance Criteria

1. THE Admin_API SHALL register every Admin_Console route in the `ADMIN` route map of `lib/auth.js`.
2. IF a request to an Admin_API route has no valid session, THEN THE Admin_API SHALL respond with status 401.
3. IF a request to an Admin_API route comes from a signed-in user who is not an Administrator, THEN THE Admin_API SHALL respond with status 403 and perform no action.
4. WHEN an Administrator sends a request to an Admin_API route, THE Admin_API SHALL check the session group on the server for every request.
5. IF a signed-in user who is not an Administrator opens `admin.html`, THEN THE Admin_Page SHALL show a message that the page is for administrators only and SHALL NOT request any Admin_API data other than the check that decides access.
6. IF a visitor with no session opens `admin.html`, THEN THE Admin_Page SHALL show the sign-in screen of the Dashboard or send the visitor to the Dashboard.
7. WHEN the Server starts, THE Server SHALL serve `admin.html` and its script files from the same public file list that serves `backtest.html`.

### Requirement 2: Navigation to the Admin Page

**User Story:** As an administrator, I want a link to the Admin Page in the account menu, so that I can reach it from the Dashboard.

#### Acceptance Criteria

1. WHILE the signed-in user is an Administrator, THE Account_Menu SHALL show an "Admin" link to `admin.html` in the place of the "Users" button.
2. WHILE the signed-in user is not an Administrator, THE Account_Menu SHALL hide the "Admin" link and SHALL show no "Users" button.
3. THE Admin_Page SHALL show a link back to the Dashboard.
4. THE Dashboard SHALL contain no users side panel (`#users-panel`) and no `users-btn` button.

### Requirement 3: Capture status and run history

**User Story:** As an administrator, I want to see the last capture, its failures, and the recent history, so that I know whether the data is complete and fresh.

#### Acceptance Criteria

1. THE Admin_API SHALL provide a route that returns the Last_Run_Record, the Resume_Point, the Progress_Record, and the Run_History.
2. WHEN the capture status is shown, THE Admin_Page SHALL display for the last run: start time, end time, duration, number of symbols done, number of symbols failed, and the Resume_Point symbol and position.
3. WHERE the last run has failures, THE Admin_Page SHALL list each failed symbol with its error text.
4. THE Admin_Page SHALL list the Run_Records of the Run_History, newest first, with at most 20 rows.
5. IF no Capture has ever run, THEN THE Admin_Page SHALL show a message that no capture has run yet.
6. IF the Cache_Table cannot be read, THEN THE Admin_API SHALL respond with status 502 and a plain error message, and THE Admin_Page SHALL show that message in the capture section only.

### Requirement 4: Saved periods per tracked symbol

**User Story:** As an administrator, I want to see how many periods are saved for each tracked symbol, so that I can find symbols with little or no history.

#### Acceptance Criteria

1. THE Admin_API SHALL return, for each symbol of the Tracked_List, the number of saved fiscal-year periods, the number of saved quarter periods, and the latest saved period, read from the Period_Table.
2. THE Admin_Page SHALL show those three values for each tracked symbol.
3. IF a tracked symbol has no saved period, THEN THE Admin_Page SHALL show 0 for both counts and a dash for the latest period.
4. IF the Period_Table cannot be read, THEN THE Admin_API SHALL respond with status 502 and a plain error message.

### Requirement 5: Start capture now

**User Story:** As an administrator, I want to start a capture from the Admin Page, so that I can refresh the data without opening a terminal.

#### Acceptance Criteria

1. WHEN an Administrator sends the start-capture request to the Server and no Capture is running, THE Server SHALL start a Capture in the same process using the Capture_Job_Module and respond with status 202 without waiting for the Capture to end.
2. IF a Capture is already running in the Job_Registry, THEN THE Server SHALL respond with status 409 and start no second Capture.
3. IF a Progress_Record exists that is not a Stale_Capture and its Capture_Source is not `server`, THEN THE Server SHALL respond with status 409 and start no Capture.
4. WHEN the Server starts a Capture, THE Server SHALL save a Run_Record with Capture_Source `server` and the email of the Administrator in the field `startedBy`.
5. WHILE a Capture started from the Admin_Page runs, THE Admin_Page SHALL poll the Admin_API at an interval of 3 seconds and show the current symbol and position ("symbol 12 of 40").
6. WHEN a Capture started from the Admin_Page ends, THE Admin_Page SHALL reload the capture status and show the result counts.
7. THE Capture_Job_Module SHALL apply the same time budget, resume handling, peer scoring, and logging rules as the Capture_CLI, with the default time budget of 240 seconds.
8. WHERE the request runs in the Lambda_Handler, THE Lambda_Handler SHALL respond to the start-capture route with status 404.
9. WHILE a Capture is starting or running, THE Admin_Page SHALL disable the "Start capture now" button.
10. IF the Capture ends with an error that aborts the run, THEN THE Server SHALL log the error message, clear the Progress_Record, and keep running.

### Requirement 6: Clear resume point

**User Story:** As an administrator, I want to clear the resume point, so that the next capture starts at the beginning of the list.

#### Acceptance Criteria

1. WHEN the Administrator chooses "Clear resume point", THE Admin_Page SHALL ask for confirmation before sending the request.
2. WHEN the Administrator confirms, THE Admin_Page SHALL send the clear request and THE Admin_API SHALL set the Resume_Point to null.
3. IF a Capture is running when the clear request arrives, THEN THE Admin_API SHALL respond with status 409 and leave the Resume_Point unchanged.
4. WHEN the Resume_Point is cleared, THE Admin_Page SHALL show a confirmation message and refresh the capture status.
5. WHERE the Lambda_Handler serves the clear request, THE Lambda_Handler SHALL perform the same action as the Server, because the action only writes to the Cache_Table.

### Requirement 7: Tracked list view

**User Story:** As an administrator, I want to see every symbol that the capture covers and why, so that I can understand what the capture does.

#### Acceptance Criteria

1. THE Admin_API SHALL return every symbol of the Tracked_List built by `buildTrackedList`.
2. THE Admin_API SHALL return for each symbol its source: "watchlist (N users)" where N is the number of users whose watchlist holds the symbol, or "peer of X" where X is the first watchlist symbol whose peer group holds the symbol.
3. THE Admin_API SHALL return for each symbol the date of its last capture, taken from the newest `updatedAt` or capture time stored in its Period_Records.
4. THE Admin_API SHALL return no email address, user identifier, or display name in the Tracked_List response.
5. THE Admin_Page SHALL show the Tracked_List as a table with the columns symbol, source, and last capture date, and SHALL show a dash for a symbol that has never been captured.
6. WHEN the Tracked_List is shown, THE Admin_Page SHALL show the total number of tracked symbols.

### Requirement 8: Jobs section

**User Story:** As an administrator, I want to see what is running right now, so that I do not start work that collides with a running job.

#### Acceptance Criteria

1. THE Admin_API SHALL provide a route that returns, for the Capture and for the backtest, the state (running or idle), the start time, and the progress.
2. WHILE a Capture runs, THE Admin_Page SHALL show its start time, its Capture_Source, and its progress in the form "symbol 12 of 40".
3. WHILE a backtest runs, THE Admin_Page SHALL show its start time and, where the backtest reports progress, its progress.
4. WHILE a Progress_Record exists whose Capture_Source is `cli` and whose `heartbeatAt` is within 3 minutes, THE Admin_API SHALL report the Capture as running.
5. IF a Progress_Record has a `heartbeatAt` older than 3 minutes, THEN THE Admin_API SHALL report the Capture as a Stale_Capture and SHALL NOT report the Capture as running.
6. WHILE the Admin_Page shows a Stale_Capture, THE Admin_Page SHALL label the Capture as "stale (no heartbeat for more than 3 minutes)".
7. THE Admin_Page SHALL refresh the Jobs section every 3 seconds while a Job is running and every 30 seconds otherwise.
8. THE Job_Registry SHALL replace the `backtestRunning` flag in `lib/api.js`, and `checkBacktest` and `startBacktest` SHALL claim and release their slot through the Job_Registry.
9. WHEN a backtest is already running, THE Server SHALL answer a new backtest check or start request with status 409 and the message "A backtest is already running", as before.

### Requirement 9: System health

**User Story:** As an administrator, I want a quick health overview, so that I can tell which dependency is failing.

#### Acceptance Criteria

1. THE Admin_API SHALL provide a route that returns the Health_Check results for DynamoDB, Cognito sign-in, and Yahoo.
2. WHEN the health route is called, THE Admin_API SHALL run the three Health_Checks in parallel and SHALL give each a Health_Timeout of 3 seconds.
3. THE Admin_API SHALL return for each Health_Check the status (ok or failed), the response time in milliseconds, and a short error name when the check failed.
4. IF a dependency does not answer within the Health_Timeout, THEN THE Admin_API SHALL report that Health_Check as failed with the error name "timeout" and SHALL still return the other results.
5. THE Admin_API SHALL return for DynamoDB the endpoint host and port when the endpoint is local, or the text "AWS" otherwise, together with a flag `local`.
6. THE Admin_API SHALL return for each of the Cache_Table, the snapshots table, the sessions table, the users table, the Period_Table, and the backtests table the table name and the approximate item count from DescribeTable `ItemCount`.
7. IF DescribeTable fails for a table, THEN THE Admin_API SHALL return that table with the item count null and an error name, and SHALL still return the other tables.
8. THE Admin_API SHALL return the Catalog_Version, the Server start time, and the Node version (`process.version`).
9. THE Admin_Page SHALL show the Health_Check results, the table list, the Catalog_Version, the start time, and the Node version in the system health section.
10. THE Admin_API SHALL return no access key, secret, token, cookie value, client secret, or email address in the health response.

### Requirement 10: User management on the Admin Page

**User Story:** As an administrator, I want to manage users on the Admin Page, so that user management sits with the other administrator tools.

#### Acceptance Criteria

1. THE Admin_Page SHALL provide a users section with an invite form and a table of users showing email, status, and invitation date.
2. WHEN the Administrator submits the invite form, THE Admin_Page SHALL call `POST /api/admin/users` with the email address.
3. THE Admin_Page SHALL offer resend, disable, enable, and delete actions for each user, calling the existing routes `/api/admin/users/resend`, `/api/admin/users/disable`, `/api/admin/users/enable`, and `DELETE /api/admin/users`.
4. WHEN the Administrator chooses delete, THE Admin_Page SHALL ask for confirmation before sending the request.
5. THE Admin_Page SHALL show "You" instead of action buttons on the row of the signed-in Administrator.
6. THE Admin_API SHALL keep the behaviour, status codes, and messages of the existing `/api/admin/users*` routes unchanged.
7. THE Dashboard SHALL keep the Account panel, the watchlist, and Sign out behaviour unchanged.

### Requirement 11: Capture status records

**User Story:** As an administrator, I want the capture to leave durable status records, so that the Admin Page can show history and progress from any process.

#### Acceptance Criteria

1. THE Capture_Job_Module SHALL store all capture status in the Cache_Table and SHALL create no new table.
2. WHEN a Capture ends, THE Capture_Job_Module SHALL prepend a Run_Record to the Run_History and keep the newest 20 Run_Records.
3. THE Run_Record SHALL hold the start time, end time, done count, failed count, written period count, `resumePointRemains`, Capture_Source, and the failures.
4. THE Run_Record SHALL hold at most 50 failures, each as `{ symbol, error }` with the error text cut to 200 characters.
5. WHERE the Capture_Source is `server`, THE Run_Record SHALL hold the email of the Administrator who started the Capture in `startedBy`.
6. WHEN a Capture starts, THE Capture_Job_Module SHALL write the Progress_Record with `startedAt`, `index` 0, `total`, `symbol`, `source`, and `heartbeatAt`.
7. WHILE a Capture runs, THE Capture_Job_Module SHALL update the Progress_Record with the current `index`, `symbol`, and `heartbeatAt` before each symbol starts.
8. WHEN a Capture ends for any reason, including an aborted run, THE Capture_Job_Module SHALL set the Progress_Record to null.
9. IF writing the Run_Record or the Progress_Record fails, THEN THE Capture_Job_Module SHALL log the error message and continue the Capture without changing its result counts.
10. THE Capture_Job_Module SHALL leave the Last_Run_Record fields and its write unchanged.
11. THE Capture_Job_Module SHALL write the Progress_Record with a time-to-live of at most 1 hour, so that a crashed Capture leaves no permanent record.

### Requirement 12: Shared capture setup and unchanged CLI

**User Story:** As a developer, I want one capture setup shared by the CLI, the server, and later the Lambda, so that all three run identical code.

#### Acceptance Criteria

1. THE Capture_Job_Module SHALL build the Tracked_List, the `buildFull` function, and the `peersOf` function currently built in `scripts/capture.mjs`, and SHALL call `runCapture`.
2. THE Capture_CLI SHALL use the Capture_Job_Module for its capture and its `--list` option.
3. WHEN the Capture_CLI runs, THE Capture_CLI SHALL print the same summary line as before: "capture: N done, N failed, N period(s) written, resume point saved|none".
4. IF the Capture_CLI run has at least one failed symbol, THEN THE Capture_CLI SHALL exit with code 1.
5. IF the Capture_CLI run cannot start, THEN THE Capture_CLI SHALL print "capture failed: <message>" and exit with code 1.
6. WHEN the Capture_CLI runs with `--list`, THE Capture_CLI SHALL write to no table, including the status records.
7. THE Capture_CLI SHALL accept the option `--budget-seconds=N` with the same meaning as before.
8. THE Capture_Job_Module SHALL accept the Capture_Source as an input so that the Lambda_Handler can use the same module with the value `lambda` later.

### Requirement 13: Security

**User Story:** As the site owner, I want the Admin Console to expose no more data than needed, so that adding it creates no new leak or attack path.

#### Acceptance Criteria

1. THE Admin_Page SHALL render every text value received from the Admin_API (symbols, errors, emails, names, table names) with `textContent` or an equivalent that does not parse HTML.
2. THE Admin_API SHALL return no watchlist owner email address in any response other than the existing `/api/admin/users` response.
3. WHEN an unsafe request reaches an Admin_API route, THE Admin_API SHALL apply the existing Origin_Check before any action.
4. THE Admin_API SHALL return no secret, token, cookie value, or credential in any response or log line.
5. IF an Admin_API route raises an unexpected error, THEN THE Admin_API SHALL respond with status 500 and the message "Internal server error" and SHALL log only the route and the error name.
6. THE Admin_API SHALL limit the error text stored in a Run_Record and shown on the Admin_Page to 200 characters.

### Requirement 14: Documents

**User Story:** As a maintainer, I want the documents to describe the new routes and records, so that later work starts from correct information.

#### Acceptance Criteria

1. THE README SHALL describe the Admin_Page, the `npm run capture` status records, and how an administrator is created.
2. THE file `docs/requirements.md` SHALL list every new Admin_API route in its routes table with method, path, and access rule.
3. THE file `docs/requirements.md` SHALL list the cache keys `capture:runs` and `capture:progress` next to `capture:last-run` and `capture:resume`.
4. THE file `.kiro/specs/quarterly-history/requirements.md` SHALL receive a dated amendment that describes the capture status records.
5. THE file `.kiro/specs/aws-deployment/` SHALL receive a note that a later deploy needs the Lambda read routes of the Admin_API and a capture trigger, and that this feature makes no `template.yaml` change.

### Requirement 15: Tests

**User Story:** As a maintainer, I want automated tests for the Admin Console, so that later changes do not break it.

#### Acceptance Criteria

1. THE test suite SHALL include a new `admin-api-check` that tests the status codes 401 (no session), 403 (non-administrator), 202 and 409 (start capture), and 404 (start capture in the Lambda_Handler), and the shape of every Admin_API response.
2. THE test suite SHALL include a new `admin-ui-check` that tests the Admin_Page sections, the polling, the confirm step of "Clear resume point", and the use of `textContent` for server text.
3. THE test suite SHALL update `capture-check` to test the Run_History trimming to 20, the failure limits (50 entries, 200 characters), and the Progress_Record writes and clearing, including an aborted run.
4. THE test suite SHALL update `tracked-check` to test the source labels and the absence of email addresses.
5. THE test suite SHALL update `auth-ui-check` so that user management is tested on `admin.html` and the Dashboard has no users panel.
6. THE test suite SHALL update `docs-check` and `handler-check` for the new routes and documents.
7. WHEN the test suites run, THE test suites SHALL use a Server on port 3100 and SHALL NOT start or stop any process on port 3000.
8. WHEN every suite runs against the port-3100 Server, THE test suite SHALL pass with no failure.
9. THE implementation SHALL make no real AWS change and SHALL create no git commit.

### Requirement 16: Left menu

**User Story:** As an administrator, I want a menu on the left that shows one section at a time, so that I can go straight to the part I need without scrolling a long page.

#### Acceptance Criteria

1. THE Admin_Page SHALL show a left menu with the entries System, Data capture, Jobs, Tracked list and Users, in that order, and SHALL show only the selected section.
2. WHEN an administrator selects a menu entry, THE Admin_Page SHALL show that section, mark the entry as current (`aria-current="page"`) and set the address fragment (`#system`, `#capture`, `#jobs`, `#tracked`, `#users`).
3. WHEN the Admin_Page loads or the address fragment changes (reload, back and forward buttons), THE Admin_Page SHALL show the section named by the fragment, and System when the fragment is missing or unknown.
4. THE left menu SHALL be operable from the keyboard (links in tab order, Enter opens the section).
5. WHILE the viewport is 768 pixels wide or less, THE left menu SHALL be shown as a horizontal row of tabs above the section.
6. THE section elements SHALL keep their ids (`#admin-system`, `#admin-capture`, `#admin-jobs`, `#admin-tracked`, `#admin-users`) and THE polling and actions of Requirements 5, 6 and 8 SHALL keep working while their section is hidden.

### Requirement 17: Search, sort and pagination

**User Story:** As an administrator, I want to search, sort and page the long tables, so that I can find a symbol, a run or a user quickly.

#### Acceptance Criteria

1. THE Admin_Page SHALL give search, sort and pagination to the Tracked list table, the saved-periods table, the run-history table, the failed-symbols table and the Users table, and sort only to the System table list.
2. WHEN an administrator types in a table's search box, THE table SHALL show only the rows where any shown cell contains the text, ignoring case, and SHALL return to page 1.
3. WHEN an administrator selects a column header, THE table SHALL sort by that column ascending, then descending on the next selection; numbers SHALL sort as numbers, dates as dates, and empty cells SHALL sort last in both directions; the header SHALL show the direction with `aria-sort`.
4. THE paged tables SHALL show 25 rows per page by default, with a page-size choice of 10, 25, 50 or 100, Previous and Next buttons, and the text "Rows X–Y of N" (N after the search filter); WHEN no row matches, the table SHALL say "No matching rows".
5. EACH table SHALL keep its search text, sort and page while the administrator stays on the Admin_Page, including across the automatic refreshes and across switching sections.
6. THE search, sort and pagination SHALL run in the browser on the data the admin routes already return; no route, query parameter or response shape SHALL change.
7. THE Users table SHALL keep its row selectors (`#users-body tr[data-email]`) and its Resend, Disable, Enable and Delete actions SHALL keep working on every page and after sorting or searching.
8. ALL table text, including search results, SHALL be set as text, never parsed as HTML.
