# Stock Analyst Dashboard

A web dashboard for analyzing stocks with Yahoo Finance data: price charts, key financial metrics, health scores for 97 catalog metrics (95 scored, 2 info-only: the 1-day and 5-day price changes, which feed the Event check) with history and sector rank, company description, and upcoming and recent events.

The API code runs in Express on the PC and in AWS Lambda in prod (same `lib/api.js`). The cache and daily score snapshots are in DynamoDB: DynamoDB Local on the PC, Amazon DynamoDB in AWS. User accounts (in progress) use Amazon Cognito, emulated locally by the official AWS Emulator.

## Requirements

- Node.js 22 or newer, npm
- Windows: Hyper-V, Podman with a Hyper-V machine, `docker-compose`
- AWS SAM CLI (template checks)

## Setup

```powershell
npm install
```

Optional `.env` in the project root (git-ignored), read by `server.js`:

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Port for the server | `3000` |
| `DYNAMODB_ENDPOINT` | DynamoDB Local endpoint (set automatically by `npm run dev`) | `http://localhost:8000` |

## npm scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start the Podman machine and DynamoDB Local, create the tables, run `node server.js` on `PORT` (default 3000) |
| `npm run capture` | Save statement periods for the tracked list. `-- --list` prints the list and saves nothing. `-- --budget-seconds=N` sets the time budget (default 240). `-- --symbol=SYM` captures only that stock, with no time budget |
| `npm run backtest` | Run and save a backtest (localhost only). `-- --list`, `--signal` and the other flags are under Backtest |
| `npm run seed:auth` | Create the invite-only user pool in the AWS Emulator and invite the administrator |
| `npm run mailbox` | Show the codes and temporary passwords the emulator would have emailed. `-- --clear` deletes what it shows, `-- --email <address>` shows one person's mail |
| `npm run check:template` | Deploy `template.yaml` into the AWS Emulator, check every resource, delete the stack |
| `npm run test:handler` | Same as `node test/handler-check.mjs` (Lambda handler, needs DynamoDB Local) |
| `npm run test:backtest-ui` | Same as `node test/backtest-ui-check.mjs` (Backtest page in Chrome) |
| `npm run test:backtest-form` | Same as `node test/backtest-form-check.mjs` (Backtest form checks, offline) |

## Run

```powershell
npm run dev
```

This starts the Podman machine and DynamoDB Local, creates the tables if missing, and runs `node server.js`. Open http://localhost:3000. DynamoDB Local keeps its data in a named volume, so the cache and snapshot history survive restarts.

### AWS Emulator (user accounts and template checks)

The emulator keeps everything in memory and makes new keys on every start. After each start:

```powershell
$env:DOCKER_HOST = 'npipe:////./pipe/docker_engine'
docker-compose up --detach aws-emulator
$d = "$env:USERPROFILE\.aws\emulator\9297"; New-Item -ItemType Directory -Force $d | Out-Null
podman exec aws-emulator cat /home/emulator/.aws/emulator/9297/ca.pem | Set-Content -Encoding ascii "$d\ca.pem"
podman exec aws-emulator cat /home/emulator/.aws/emulator/9297/emulator_credentials | Set-Content -Encoding ascii "$d\emulator_credentials"
npm run seed:auth
```

`npm run seed:auth` creates the invite-only user pool and invites the administrator. `npm run mailbox` shows the codes and temporary passwords Cognito would have emailed. It leaves them in the queue; add `-- --clear` to delete what it shows, or `-- --email you@example.com` to show one person's mail. All emulator calls use the us-east-1 Region.

## Check before deploying

```powershell
npm run check:template
```

Deploys `template.yaml` into the AWS Emulator with `sam build` and `sam deploy`, checks every resource, then deletes the stack. Prod deploys (Phase 2, not started) use `sam deploy --config-env prod` in ap-southeast-7.

## API

| Endpoint | Description |
|---|---|
| `GET /api/stock/:symbol/full` | Combined data used by the dashboard |
| `GET /api/stock/:symbol/quotes` | One year of daily prices |
| `GET /api/stock/:symbol/sector` | Sector peers and rank |
| `GET /api/stock/:symbol/events` | Description, upcoming and recent events |
| `GET /api/stock/:symbol/snapshots` | Saved daily score snapshots |
| `GET /api/stock/:symbol/history` | Saved statement periods, scores per period and 10 years of daily prices |
| `/api/auth/*`, `/api/me*` | Sign-in, profile and watchlist |
| `/api/admin/*` | Admin page data and actions (administrators only): system, capture, capture log, jobs, tracked list, one-stock saved data and re-capture, users |
| `/api/backtest/runs*`, `POST /api/backtest/check` | Backtest runs and the readiness check (localhost only) |

## Statement history

Yahoo returns only the latest 4 fiscal years and 5 quarters of statements. The capture job saves every period it sees in the periods table (`stock-dashboard-${Stage}-periods`), so history grows over time. It covers every symbol in any user's watchlist plus each one's peer group.

```powershell
npm run capture             # save periods for the tracked list (needs DynamoDB Local)
npm run capture -- --list   # print the tracked list and capture nothing
npm run capture -- --budget-seconds=60   # time budget in seconds (default 240)
npm run capture -- --symbol=KBANK.BK     # capture one stock only (no time budget, no resume point)
```

A run that uses up its time budget saves a resume point and continues from it next time. Running it twice on unchanged Yahoo data changes nothing. The weekly schedule (`CaptureFunction` in `template.yaml`) is defined but not deployed.

## Admin page

`admin.html` is the Admin page, for administrators only. A signed-in user who is not an administrator sees only an "Administrators only" message; a signed-out visitor is sent to the sign-in page. For an administrator, the **Admin** link in the dashboard header replaces the old Users button. The page has five sections. A menu on the left shows one section at a time, and the address carries the section as a `#fragment` (for example `admin.html#users`), so a link or a reload opens the same section. On a narrow screen the menu becomes a row of tabs.

- **System**: health checks, table item counts, catalog version, server start time and Node.js version. The table list can be sorted, and nothing else.
- **Data capture**: the last run, the resume point, the live progress, the run history, saved periods per tracked symbol, and the failed symbols of a run. Buttons start a capture (Express only; the Lambda has no start route) and clear the resume point.
- **Jobs**: the capture and backtest jobs that are running now, with a live line (stock, market, step such as "Scoring periods 3 of 9", counts, time budget left) and a searchable activity log of the newest 200 events.
- **Tracked list**: every tracked symbol, why it is tracked, and when it was last captured, with Market (TH, US, Other), Exchange and last result, plus market filter chips and a count line. Clicking a row opens a stock panel (`admin.html#tracked/SYMBOL`) with that stock's saved statement items, metrics and scores per period (missing values shown as "missing", never 0), and a "Re-capture this stock" button (Express only, 60 s limit, shows what changed). It shows no user email addresses. You can search it, sort by clicking a column header, and page through it 10, 25, 50 or 100 rows at a time.
- **Users**: invite, list and remove users (moved here from the dashboard).

The saved periods, run history, failed symbols and Users tables have the same search, column-header sort and pagination as the tracked list. All of this happens in the browser (`src/table-control.js`) on data the page already loaded, so no API route changed.

All `/api/admin/*` routes answer 403 to anyone outside the `admin` group.

### Capture status records

Capture runs are recorded in the cache table next to `capture:last-run` and `capture:resume`:

- `capture:runs`: the history of the last 20 runs, newest first. Each entry has the source (`cli`, `server` or `lambda`), start and end times, counts and up to 50 failures. `startedBy` holds the administrator's email only for runs started from the Admin page.
- `capture:log`: the newest 200 activity events of the current run (emptied when a run starts, expires after 1 day).
- Each run entry also holds a per-stock `results` list (status ok, failed or not-reached, time, periods added, revised, re-scored, unchanged; up to 500 entries, notes cut to 200 characters). `capture:progress` also carries the current step, period, counts and time budget left.
- `capture:progress`: the live progress of the run in flight (position, total, current symbol, heartbeat). It expires after 1 hour and is cleared when the run ends, so a crashed run does not look running for long.

`npm run capture`, the Admin page and the Lambda all use the shared `lib/capture-job.js`, so they write the same records.

### Creating an administrator

An administrator is a Cognito user in the `admin` group. `npm run seed:auth` creates the `admin` group and invites the administrator (default `kungdev.s@gmail.com`; set `ADMIN_EMAIL` to use another address), then `npm run mailbox` shows the temporary password. To make another user an administrator, add them to the `admin` group in the user pool. Their next sign-in carries the group.

## Dashboard tabs

The tabs are Overview, Price Momentum, Profitability & Balance Sheet, Cash Flow, Growth, Relative Value, Health and History. Each category tab shows only that category's metrics. The Overview is a summary: company panels, the key cards, the **Event check**, the category chart (click a bar to open that category's tab), the top and bottom 5 metrics, and a coverage summary ("N of M metrics scored ...") with a link to each category. The Event check it shows the 1-day and 5-day price moves as multiples of the stock's normal move, the market-adjusted move, the volume spike and the news of those days. You set the threshold (1 to 6, default 2.5, kept in your browser). It is not in the score and is not investment advice.

The **Health** tab's Health Checks chart shows the five category scores at each month end. The **Close price** pill under it overlays the stock's close (the last close on or before each month end) on a left axis; it is off by default and the choice is kept in the browser.

The **History** tab shows category scores per saved period, a table of key metrics with a picker to add or remove metrics, and Price Momentum over 10 years of daily prices. Statement history starts with 4 fiscal years and 5 quarters at the first capture and reaches 10 years of annual data about 2032.

## Backtest (localhost only)

Tests how the dashboard's scores and a buy/sell strategy would have done on saved statement history and Yahoo prices. It runs only against DynamoDB Local; the store, CLI and API refuse any other endpoint, and the backtest table and routes are not in `template.yaml` or `lambda/`.

```powershell

npm run backtest                      # run with the defaults below and save the run

npm run backtest -- --list            # print saved runs and run nothing

npm run backtest -- --signal          # signal diagnostics only (no strategy figures)

npm run backtest -- --market TH --from 2024-01-01 --to 2026-01-01 --out report.md

```

Needs `DYNAMODB_ENDPOINT` set to a local endpoint (`npm run dev` sets it). Options: `--market`, `--universe`, `--from`, `--to`, `--entry`, `--exit`, `--rebalance`, `--rebalance-mode`, `--no-trade-band`, `--static-sleeve`, `--weighting`, `--fixed-weights`, `--cash-target`, `--max-deploy`, `--contrib`, `--contrib-amount`, `--contrib-every`, `--capital`, `--risk-free`, `--max-positions`, `--max-weight`, `--commission-bps`, `--slippage-bps`, `--oos`, `--seed`, `--horizon`, `--groups`, `--min-coverage`, `--walk-forward`, `--signal`, `--list`, `--out`. Exit codes: 0 done, 1 invalid setting, 2 refused, 3 data or store failure.

Defaults: market `US`; buy when health score >= 3.5, sell when below 3.0; rebalance every 3 months to target with a 20% no-trade band; up to 20 positions, 10% max weight, equal weighting, no cash reserve; lump-sum 10,000 starting capital; 10 bps commission and 10 bps slippage; last 30% of dates held out of sample; signal horizon 252 days, 5 groups, seed 12345.

The **Backtest** page (http://localhost:3000/backtest.html, linked from the dashboard header, needs sign-in) has the same settings and a signal-only toggle. To test a strategy there:

1. Open **How a backtest works** at the top if you are new to backtesting.
2. Pick a template: **Custom** (the defaults), **Buy quality, hold**, **Momentum rotation**, **Monthly DCA into my watchlist** or **Buy unusual drops of healthy companies**. A template fills the form; change anything afterwards and the picker shows "Custom (edited)".
3. Fill in the basic settings: market, stocks (or **Use my watchlist**), dates, the buy and sell rules, the rebalance schedule and the money plan. Every setting has a one-line hint, and **ⓘ** opens a longer explanation with an example. Costs, sizing, the cash reserve, fixed assets and the test settings are under **Advanced**, collapsed, with the defaults; a badge shows when one is changed.
4. Press **Check data** or **Run backtest**. The form is checked in the browser first, with the same rules as the server: a mistake is shown in plain words next to the setting and nothing is sent. Then the readiness check (`POST /api/backtest/check`) loads the same data as a run and says whether the run would be **ready**, **thin** (low-confidence: offers "Run anyway") or **blocked** (it would be refused: shows the saved data per stock and what to do, for example star the stocks and run `npm run capture`). The check runs no simulation, saves nothing and is not counted as a trial. Run starts only when the data is ready, or after "Run anyway".

The result shows the disclaimer, verdict, signal summary, performance figures, equity curve against both benchmarks, allocation over time and trades.

Every saved run records the `catalogVersion` (a hash of the metric catalog; `npm run backtest -- --list` shows it). A run scored with a different catalog is flagged as not comparable. The fifth template, **Buy unusual drops of healthy companies**, buys when `event:move5d` is at or below -2.5 and the health score is 3.5 or more, and sells below 3.0. Rules can use the event fields `event:move1d`, `event:move5d`, `event:excess5d` and `event:volumeSpike`; news headlines are not used because Yahoo keeps no dated news history.

A backtest cannot promise profit and is not investment advice. Results rest on a short statement history (Yahoo gives 4 fiscal years and 5 quarters) that grows over time as the capture job saves periods, so early runs are thin and may be refused or marked low-confidence. Real AWS deployment comes later and is not part of this feature.

## Project structure

```
index.html, styles.css     Front end entry point and styles
glossary.html              Every metric: "What it means · how to read it", formula, Yahoo inputs, scoring rule and its source; "How scores work" with a worked example (#scoring)
src/                       Dashboard, charts, metrics, metric docs, events (ES modules)
backtest.html, src/backtest*.js   Backtest page: form, browser checks, help text, templates, results
admin.html                 Admin page (administrators only)
src/admin.js, src/admin-users.js   Admin page: sections and polling; user management
src/table-control.js       Admin page table search, column sort and pagination (browser only)
data/metrics-catalog.json  Metric definitions and scoring
server.js                  Express: static files + API on :3000
lib/api.js                 Route code shared by Express and Lambda (Yahoo client, scoring)
lib/store.js               DynamoDB store (cache, snapshots, sessions, users, periods; backtests locally)
lib/auth.js                Cognito sign-in, sessions, profile and admin routes
lib/capture.js, tracked.js, period-scoring.js   Statement capture job, tracked list, per-period scores
lib/capture-job.js         Shared capture run with status records (capture:runs, capture:progress)
lib/jobs.js                In-process registry of running jobs (capture, backtest)
lib/admin.js               Admin routes (/api/admin/*), administrators only
lambda/capture-handler.js  Weekly capture Lambda entry point (not deployed)
lib/backtest/              Backtest engine (pure: no network or database calls)
lib/aws-local.js           AWS Emulator connection settings (local only)
lambda/handler.js          Lambda entry point (API Gateway HTTP API)
template.yaml              SAM template (S3 + CloudFront, Lambda + HTTP API, DynamoDB)
compose.yaml               DynamoDB Local and AWS Emulator containers
scripts/                   dev, seed-auth, mailbox, check-template, capture, backtest
infra/aws-emulator/        Emulator Dockerfile and its local email-code Lambda
test/                      Check scripts (node test/<file>.mjs)
docs/                      Metric audit notes, AWS probe result
```

## Tests

Each check is a script in `test/`, run with `node test/<file>.mjs`. Most read `BASE_URL` (default `http://localhost:3000`).

| Script | Needs |
|---|---|
| `store-check`, `handler-check` | DynamoDB Local |
| `events-check`, `capture-check`, `tracked-check`, `period-scoring-check`, `live-equality-check`, `live-equality-property-check` | nothing (fixtures, offline) |
| `self-calc-audit` | running server with live Yahoo data; writes `docs/metric-self-calc-audit.md` |
| `check-links` | network (checks that the "check real data" pages respond) |
| `e2e-check`, `docs-check`, `metrics-check`, `history-check`, `browser-check` | running server and the AWS Emulator: every `/api/stock` route needs a session, which `test/lib/session.mjs` gets for a reusable test user; `browser-check` needs Chrome (`CHROME_PATH`) |
| `auth-check` | DynamoDB Local and the AWS Emulator; starts its own server |
| `seed-auth-check` | AWS Emulator after `npm run seed:auth` |
| `backtest-config-check`, `backtest-rules-check`, `backtest-pit-check`, `backtest-signal-check`, `backtest-strategy-check`, `backtest-engine-check`, `backtest-rebalance-check`, `backtest-contributions-check`, `backtest-smoke-check` | nothing (fixtures, offline) |
| `backtest-store-check`, `backtest-cli-check` | DynamoDB Local |
| `backtest-api-check` | DynamoDB Local and the AWS Emulator; covers the readiness check; also checks that `template.yaml` and `lambda/handler.js` have no backtest resource or route |
| `backtest-form-check` (`npm run test:backtest-form`) | nothing (offline: browser validator matches the server validator, every setting has a form field and help text, every template is valid) |
| `jobs-check`, `capture-job-check`, `health-check`, `table-control-check`, `market-check`, `auth-routes-check`, `admin-stock-check`, `admin-recapture-check` | nothing (fixtures, offline) |
| `admin-api-check` | DynamoDB Local and the AWS Emulator; starts its own server |
| `admin-ui-check` | DynamoDB Local, the AWS Emulator and Chrome; starts its own server |
| `backtest-ui-check` (`npm run test:backtest-ui`) | DynamoDB Local, the AWS Emulator and Chrome; starts its own server |

Every `/api` route except `/api/auth/*` needs a signed-in session. Accounts are invite only; see `.kiro/specs/aws-deployment/design.md` (Phase 3).

## License

MIT
