# Implementation tasks

**Phase 1 is local only.** No task in Phase 1 creates, changes or deletes anything in AWS. Phase 2 starts only when the owner approves. Phase 3 is built and tested locally against the official AWS Emulator; its prod part waits for Phase 2.

Each task ends with a demo and tests.

---

## Phase 1: Local only (implement after spec approval)

- [x] 0. Prerequisites on the PC
  - [x] 0.1 Enable Hyper-V (admin: `Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All`, restart) and add the user to the "Hyper-V Administrators" group (sign out and in).
  - [x] 0.2a Podman 6.2.1 installed; Hyper-V provider set in `%APPDATA%\containers\containers.conf`.
  - [x] 0.2b Machine `podman-machine-default` (Hyper-V, Fedora, 4 CPU, 2 GiB) created and running; `docker-compose` 5.8.1 installed (winget, user scope). Docker-compatible API on `npipe:////./pipe/docker_engine` works with `docker-compose`.
  - [ ] 0.2c Owner: sign out and back in so the session gets the "Hyper-V Administrators" group. Until then `podman compose` and `podman machine list/start` show a permission warning; `docker-compose` with `DOCKER_HOST` works.
  - [x] 0.3 AWS SAM CLI 1.174.1 installed.
  - [x] 0.4 Verified: Podman 6.2.1, SAM CLI 1.174.1, `podman run --rm quay.io/podman/hello` OK. (`podman compose version` waits on 0.2c.)
  - [x] 0.5 AWS CLI 2.42 installed; profile `my-aws-account` set to `ap-southeast-7` (checked; not used in Phase 1).
  - _Requirements: 3_

- [x] 1. DynamoDB store (tests first; SQLite removed)
  - [x] 1.1 Write `test/store-check.mjs` first: put/get, expired items return null, 1 MB round trip, chunked round trip, snapshots sorted by day, clear error when DynamoDB Local is down. Runs against DynamoDB Local.
  - [x] 1.2 Added `compose.yaml` with `dynamodb` (docker.io/amazon/dynamodb-local, named volume). No `table-init` container: `store.ensureTables()` creates the local tables at server start (simpler, one image fewer).
  - [x] 1.3 Write `scripts/migrate-sqlite-snapshots.mjs` and copy the existing snapshots from `data/stock-cache.db` into DynamoDB Local (report the row count). Done: 248 rows for 138 symbols copied and verified; script deleted afterwards.
  - [x] 1.4 `lib/store.js`: AWS SDK v3, gzip, single item ≤ 350 KB else chunks, TTL attribute, `DYNAMODB_ENDPOINT` override, dummy local credentials. Measured `/full` sizes: JSON 222–295 KB, gzip 48–79 KB (all fit one item; chunking kept as a safety net and tested with a 977 KB value).
  - [x] 1.5 Remove the SQLite code from `server.js` and the migration script; `data/stock-cache.db` deleted after the owner approved.
  - [x] 1.6 Add `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb`.
  - Result: `store-check` 17/17 pass; e2e, events, docs, metrics, history and browser suites all pass against `node server.js` on DynamoDB Local; the server refuses to start with a clear message when DynamoDB Local is down.
  - _Requirements: 1.1–1.6_
  - Demo: start DynamoDB Local (compose), migrate snapshots, then `node test/store-check.mjs` passes; `/api/stock/KBANK.BK/snapshots` shows the migrated history.

- [x] 2. Shared route code and Lambda handler
  - [x] 2.1 Remove legacy routes (`/api/stock/:symbol`, `/summary`, `/financials`, `/profile`). Done; they return 404 and existing tests pass.
  - [x] 2.2 Move the Yahoo client, `buildFull`, sector, events and snapshot logic into `lib/api.js` (`createApi({ store, fetchImpl })`), returning `{ status, body }`; keep `validSymbol` and the 400/404/502 mapping there.
  - [x] 2.3 Rewrite `server.js` as a thin Express wrapper using DynamoDB Local.
  - [x] 2.4 Add `lambda/handler.js` (HTTP API v2 → `api[route]` → `{ statusCode, headers, body }`).
  - [x] 2.5 Write `test/handler-check.mjs`: 200, 400, 404, unknown route, JSON + `no-store` headers, second call from DynamoDB Local; Yahoo replaced by fixtures (offline).
  - [x] 2.6 Make all existing tests read `BASE_URL` (default `http://localhost:3000`) and `CHROME_PATH`.
  - [x] 2.7 Run every existing suite against local quick mode (Express + DynamoDB Local): e2e, metrics, docs, history, events, browser.
  - _Requirements: 2.1–2.5, 6_
  - Demo: dashboard unchanged on `localhost:3000`; `handler-check` passes.

- [x] 3. SAM template, local stack and template check
  - [x] 3.1 Write `template.yaml` (Stage + Architecture parameters, ApiFunction, log group 30 days, HttpApi, CacheTable with TTL, SnapshotsTable, SiteBucket + OAC, Distribution, tags, outputs).
  - [x] 3.2 Write `samconfig.toml` with one `prod` profile (`ap-southeast-7`, `my-aws-account`), used only in Phase 2.
  - [x] 3.3 Tried `sam local start-api` with Podman: it fails (SAM's Docker client gets `RemoteDisconnected` from the Podman pipe). A fallback runner and nginx were used for a while.
  - [x] 3.4 Tried running the whole stack in the AWS Emulator (owner request): `sam deploy` and the HTTP API work, but the emulator's Lambda has no internet access, is not real Node.js and ignores code-only redeploys. Owner chose option 1.
  - [x] 3.5 Option 1: removed nginx (`web` service, `nginx.conf`), `sam local`, `scripts/local-lambda.mjs`, `env.local.json` and `scripts/dev-aws.mjs`. `npm run dev` (`scripts/dev.mjs`) starts the Podman machine and DynamoDB Local, reports whether the emulator is ready, then runs `node server.js`.
  - [x] 3.6 `npm run check:template` (`scripts/check-template.mjs`): `sam build` + `sam deploy` of `template.yaml` into the emulator with only the emulator's endpoint, keys and CA, checks every resource, deletes the stack, and removes the retained local users table.
  - [x] 3.7 Emulator region set to us-east-1 in `lib/aws-local.js` (the emulator's DynamoDB rejects ap-southeast-7). Auth setup re-seeded there.
  - [x] 3.8 `sam validate --lint` passes.
  - _Requirements: 3.1–3.8_
  - Demo: `npm run dev`, open `localhost:3000`, load KBANK; `npm run check:template` passes.
- [x] 4. Repository hygiene
  - [x] 4.1 Add `data/stock-cache.db`, `.aws-sam/`, `test/screenshot-*.png`, `env.auth.local.json` to `.gitignore`.
  - [x] 4.2 `git rm --cached data/stock-cache.db` and the 21 `test/screenshot-*.png` files (`.gitignore` has no effect on tracked files). Not committed yet.
  - [x] 4.3 Removed unused files and code (owner approved): `src/state.js`, `src/process-data.js`, `src/render.js`, `src/validate.js`, `src/format.js` and their tests; `data/TSLA.json`, `data/UNKNOWN2.json`, `data/index.json`, `data/stock.schema.json`; `test/save-event-fixtures.mjs`; the probe files; screenshots; `.aws-sam/`; `data/stock-cache.db`; npm scripts `start`, `serve`, `test` and the `http-server` package. Kept: `images-investing/`, `report/`, `docs/`.
  - _Requirements: 4.1, 4.2_
  - Demo: `git status` no longer shows the database or screenshots.

- [x] 5. GitHub CI tests (no AWS)
  - [x] 5.1 Write `.github/workflows/ci.yml`: Node 22, `npm ci`, `events-check`, `store-check` (DynamoDB Local service container), `handler-check`, `sam validate --lint`; `permissions: contents: read`, no AWS credentials.
  - [x] 5.2 Open a test pull request on `kungdevz/stock-analyst-dashboard` with a deliberately failing test to confirm CI fails, then fix it.
  - _Requirements: 5.1–5.3_
  - Demo: the pull request shows the CI check failing, then passing.

---

## Phase 2: AWS deployment (deferred until the owner approves)

- [x] 6. Yahoo-from-AWS probe (run 2026-11-30, all resources deleted): Yahoo works from Lambda in ap-southeast-7, 75/75 requests 200, no blocking; `sector` 1.2–2.4 s, so no `SectorWorker`; arm64 available; region enabled. Fixed `src/package.json` (`"type": "module"`, needed by Node 22 on Lambda) and `MemorySize: 512` (account limit). Account allows 10 concurrent executions. Details: `docs/aws-probe-result.md`. _Req 7_
- [ ] 7. First deploy of `prod` (after the local suites and `npm run check:template` pass): `sam deploy --config-env prod`, `scripts/upload-frontend.mjs`, timing checks, sector background scoring only if needed, smoke tests on the prod URL. _Req 8_
- [ ] 8. GitHub OIDC role (`infra/github-oidc.yaml`, trusted for the `prod` environment only) and `deploy.yml` (tests on `main`, prod after approval). _Req 9_
- [ ] 9. Budget alarm (`infra/account.yaml`, US$10/month unless changed, emails to kungdev.s@gmail.com) and `docs/deploy.md`. _Req 10_

- [ ] 16. Provision the quarterly-history infrastructure in prod (built and checked locally by quarterly-history tasks 3.2, 9.2, 11.1, 11.2 and 11.3; deploys together with task 7, after the owner approves Phase 2). One view of what prod gains:
  - [ ] 16.1 Resources in `template.yaml`: `PeriodsTable` (`stock-dashboard-prod-periods`, keys `symbol`/`period`, PAY_PER_REQUEST, TTL on `ttl`, SSE), `CaptureFunction` (`lambda/capture-handler.handler`, 300 s timeout, arm64) with `rate(7 days)` schedule and its 30-day log group, `PERIODS_TABLE` and `DynamoDBReadPolicy` on `ApiFunction` for `GET /api/stock/:symbol/history` (covered by the existing `/api/{proxy+}` route). Review `sam deploy --config-env prod` changeset first; expect only additions.
  - [ ] 16.2 Least privilege check on the prod roles: `CaptureFunction` has Crud on Cache and Periods and Read on Users only; no access to Sessions or Snapshots.
  - [ ] 16.3 Smoke tests on the prod URL: signed-in `GET /api/stock/KBANK.BK/history` returns 200 (empty periods and a 10-year price series before the first capture), 401 without a session.
  - [ ] 16.4 First capture: invoke `CaptureFunction` once by hand, check `capture:last-run` (done, failed, resume point) and CloudWatch logs (counts only, no emails or cookies); then let the weekly schedule run. Check Yahoo access from Lambda holds for the longer run (task 6 probe covered short requests only).
  - [ ] 16.5 Cost and alarms: add `CaptureFunction` errors and duration to the task 9 budget and alarm review; confirm DynamoDB on-demand cost stays within the US$10/month budget.
  - [ ] 16.6 Admin console on Lambda (prod deployment step; code built locally by admin-console task 4.4, `lambda/handler.js` now builds `createAdminRoutes({ lambdaMode: true })`). No new table, function, schedule, route or environment variable: the routes sit under the existing `ANY /api/{proxy+}`, and `POST /api/admin/capture/run` is absent on Lambda (404). Before deploy, decide and, if needed, add to `template.yaml` (not changed here): `ApiFunction` currently has Crud on Cache, Snapshots, Sessions and Users and Read on Periods only. The admin routes also need `dynamodb:DescribeTable` on the tables for `ItemCount` (the system check isolates per-table failures, so a missing grant shows as a failed row, not a 500) and `cognito-idp:DescribeUserPool` on the user pool for the Cognito health check (the user pool ID/ARN would come from the existing auth configuration). `capture/resume/clear` writes `capture:resume` in the Cache table, already covered by Crud. Smoke test on the prod URL: admin `GET /api/admin/system` and `GET /api/admin/capture` return 200, `POST /api/admin/capture/run` returns 404, non-admin returns 403, no session returns 401. Local status: handler check only against DynamoDB Local, nothing in AWS or the emulator changed. Update for the capture step, run results, `capture:log` and Stock panel terms added to the admin-console spec: `capture:log` and the extra `capture:progress` and run-record fields live in the existing Cache table (already Crud), so there is still no new table, function, schedule or environment variable. Admin routes that take a `:symbol` segment also sit under `ANY /api/{proxy+}`. Whether the one-stock Recapture is Server-only (404 on Lambda, like `capture/run`) is to be confirmed when its requirement is written; if it is allowed on Lambda, `ApiFunction` would need Crud on the Periods table. Build and check it locally first (DynamoDB Local, AWS Emulator) before any prod deploy; nothing in AWS or `template.yaml` changed. _Owning spec: `.kiro/specs/admin-console` (task 4.4, Requirements 5.8, 6.5)._
  - _Requirements: quarterly-history 13.1–13.4; aws-deployment 8_

- [x] 17. Simulator first (AWS Emulator, no real AWS): the quarterly-history infrastructure deploys into the emulator with sam deploy; 
pm run check:template 37/37 checks PeriodsTable keys and TTL, CaptureFunction handler, environment, arm64, 300 s timeout, weekly 
ate(7 days) schedule and least-privilege policies (no Sessions or Snapshots access), then deletes the stack. sam validate --lint passes, and all 17 local suites pass against DynamoDB Local. Not covered by the emulator (its Lambda has no internet and is not real Node.js): a long capture run against Yahoo from Lambda, and real IAM. Those two are what task 18 would add.

- [ ] 18. Real-AWS test of the quarterly-history infrastructure (owner order: simulator first, then the localhost backtest feature (`.kiro/specs/backtest`), and only then real AWS; runs only after the owner says go; owner approved this one test only: temporary stack, total cost under US$1, delete everything afterwards). Rules for every sub-task: profile `my-aws-account`, region `ap-southeast-7`; stack `stock-dashboard-prod-test`; `Stage=prod` table names; never touch any other stack or resource; no Cognito, SES or OIDC; no CloudFront changes beyond what the template creates and deletes; stop and report on any unexpected cost, resource or error.
  - [ ] 18.1 Preflight (read-only): `aws sts get-caller-identity --profile my-aws-account` shows the expected account; list stacks, `stock-dashboard-*` DynamoDB tables, Lambda functions, S3 buckets and CloudFront distributions to confirm nothing exists yet (stop if something does); `sam validate --lint`; run all local suites once more; write the baseline into `docs/aws-test-run.md`.
  - [ ] 18.2 Deploy: `sam build`, then `sam deploy --stack-name stock-dashboard-prod-test --region ap-southeast-7 --profile my-aws-account --parameter-overrides Stage=prod --capabilities CAPABILITY_IAM --resolve-s3 --no-confirm-changeset`. Record the stack outputs and resource list.
  - [ ] 18.3 Test with the smallest possible usage: confirm `PeriodsTable` keys and TTL; invoke `CaptureFunction` once with a tiny Tracked_List (one watched symbol, a small time budget) and check `capture:last-run`, the written periods and CloudWatch log lines (counts only); check the weekly schedule rule exists and leave it; invoke the API Lambda for `history` directly (no sign-in exists in this stack, so a 401 or 503 is the expected result) to confirm the route is wired. Do not upload the frontend and do not load-test.
  - [ ] 18.4 Delete everything: `sam delete --stack-name stock-dashboard-prod-test --no-prompts`; empty `SiteBucket` first if needed; delete the retained `UsersTable` by hand (`DeletionPolicy: Retain`); delete log groups and the SAM artifact bucket objects created by `--resolve-s3`. Verify with list commands that no stack, table, function, bucket, distribution or log group from this test remains.
  - [ ] 18.5 Cost check and report: read Cost Explorer or the billing page for the test window (note that charges can lag by about a day), state the estimated cost, and finish `docs/aws-test-run.md` (what was created, what was tested, what was deleted, cost, findings for tasks 7 and 16).
  - _Requirements: quarterly-history 13.1–13.4; aws-deployment 8, 10_

---

## Phase 3: User accounts (local, on the official AWS Emulator)

Local only, like Phase 1. Tasks 10–14 run against the AWS Emulator in Podman (us-east-1); the API runs in Express on the PC; nothing touches AWS.

- [x] 10. Emulator probe
  - [x] 10.1 Build `localhost/aws-emulator:latest` from `infra/aws-emulator/Dockerfile` and run it on `127.0.0.1:9297`.
  - [x] 10.2 `test/probe-cognito-otp.mjs`: CustomEmailSender Lambda + KMS + SQS, sign up, confirm, password + email OTP, JWKS verification, refresh, revoke, forgot password, global sign-out. Extended to invite only (`AdminCreateUser`, temporary password, `NEW_PASSWORD_REQUIRED`, resend, `admin` group claim). Result: 35/35 checks pass. Findings: password sign-in returns `MFA_SETUP` until `AdminSetUserMFAPreference` is called; after `NEW_PASSWORD_REQUIRED` the emulator issues tokens without OTP, so the backend revokes them and signs in again to require the OTP. The probe file was deleted afterwards; `test/seed-auth-check.mjs` keeps the key checks.
  - _Requirements: 11.9_
- [x] 11. Local emulator stack
  - [x] 11.1 Add the `aws-emulator` service to `compose.yaml`; document the owner's credential copy step (SigV4 stays on), writing ASCII files.
  - [x] 11.2 `scripts/seed-auth.mjs` (idempotent; recreates KMS keys, SQS queue, role, Lambda, invite-only pool, `admin` group and client after each restart, and invites kungdev.s@gmail.com as admin; writes gitignored `env.auth.local.json`). `scripts/dev-mailbox.mjs` and `npm run mailbox`.
  - [x] 11.3 Add Sessions (GSI `userId`) and Users tables to `store.ensureTables()` and `template.yaml`.
  - Result: `lib/aws-local.js` (emulator client settings, reads UTF-16 or ASCII files); Lambda code in `infra/aws-emulator/code-sender/index.mjs`; seed is idempotent (second run reuses everything); codes queue keeps 14 days; `test/seed-auth-check.mjs` 15/15 pass; tables created with GSI `byUser` and TTL; `store-check`, `handler-check`, `e2e-check`, `sam validate --lint` and `docker-compose config` pass.
  - _Requirements: 11.9, 11.10_
- [x] 12. Auth routes and guard (tests first)
  - [x] 12.1 Write `test/auth-check.mjs` against the emulator (self sign-up refused, invite, first sign-in with new password + OTP, 401 on every guarded route, 403 for non-admins, disable ends sessions, refresh, sign-out, CSRF, no personal data in logs).
  - [x] 12.2 `lib/auth.js`: Cognito client from config, `SECRET_HASH`, KMS-encrypted refresh tokens, `aws-jwt-verify` with configurable issuer; routes from the design wired into `lib/api.js`, `server.js` and `lambda/handler.js`; guard on all `/api/*` except `/api/auth/*`.
  - [x] 12.3 `/api/me` profile routes (display name, watchlist up to 50 symbols), change password.
  - [x] 12.4 `/api/admin/users` routes: list, invite, resend, disable, enable, delete; the admin cannot disable or delete themselves.
  - [x] 12.5 `template.yaml`: one route `ANY /api/{proxy+}`; CloudFront `/api/*` allows POST, PUT, PATCH, DELETE. `npm run check:template` checks both.
  - [x] 12.6 `server.js` serves only the frontend files (it used to serve the whole project folder, including `env.auth.local.json`); `cors()` removed (same-origin only).
  - Result: `auth-check` 80/80 (no session -> 401 on every route; invite; temporary password -> new password -> OTP; wrong step -> 409; wrong OTP, CSRF Origin, cookie flags; session stored under a SHA-256 of the cookie; refresh token KMS-encrypted; expired access token refreshed; profile validation; change password; sign-out; sign-out everywhere; forgot/reset; non-admin 403; disable ends sessions at once; enable; delete; admin cannot disable or delete self; no emails, codes, passwords or cookies in the server log). `handler-check` 29/29 with a stub sign-in module, including fail-closed 503 when sign-in is not configured. `check:template` 27/27, `sam validate --lint` OK.
  - _Requirements: 11.1–11.8, 11.10_
- [x] 13. Sign-in pages
  - [x] 13.1 `src/auth.js` views (sign in, OTP, new password on first sign-in, forgot, reset), header sign-out buttons, 401 handling.
  - [x] 13.2 Watchlist star button and list; Users page for admins; Account panel (display name, change password, sign out everywhere).
  - [x] 13.3 `test/auth-ui-check.mjs` (puppeteer, full flow in Chrome; `SHOTS=1` saves screenshots).
  - Result: `auth-ui-check` 46/46 in Chrome (about 20 s): sign-in screen only when signed out; wrong password, mismatched and weak new password, wrong code; first sign-in; HttpOnly cookie not readable by the page; watchlist star, list, reload, click to load; display name (< > refused); Users page invite, resend, disable (user sent to sign-in), delete; invited user has no Users button; session ended on the server sends the page to sign-in; forgot/reset; sign out; sign out everywhere; no page errors. `browser-check` still passes.
  - _Requirements: 11.1–11.6_
- [x] 14. Existing suites signed in (done with task 12, so nothing stayed broken)
  - [x] 14.1 `test/lib/session.mjs`: one reusable test user (suite-user@example.com), password and session cookie cached in gitignored `env.test-user.local.json`; signs in again only when needed. e2e, docs, metrics, history, self-calc-audit (fetch) and browser (puppeteer cookie) use it. All 9 suites pass; `check:template` passes.
  - _Requirements: 6, 11.7_
- [ ] 15. Prod (after Phase 2 is approved): Cognito (invite only, no Lambda trigger), SES identity in ap-southeast-1 with sending policy, `scripts/bootstrap-admin.mjs` for kungdev.s@gmail.com, SSM SecureString, KMS key and IAM permissions in `template.yaml`; Lambda env `COGNITO_*`, `SESSION_KMS_KEY_ID` and **`SITE_ORIGIN`** (CloudFront does not forward the Host header, so without it every POST/PUT/DELETE is refused by the CSRF check); SES production access; re-check `MFA_SETUP` behaviour and OTP length on real Cognito. _Req 11_
- [x] 19. Backtests_Table (recorded for tracking; local only, nothing to deploy). Owner: .kiro/specs/backtest (Requirement 1, 13). lib/store.js creates stock-dashboard-local-backtests (partition key runId) in ensureTables() only against a Local_Endpoint (localhost, 127.0.0.1, ::1); saved results go gzipped to the existing Cache_Table under backtest:result:<runId>. The backtest store, CLI and API refuse any other endpoint, so this table, its routes and its results never reach template.yaml, lambda/ or real AWS.
  - Note: the backtest table and routes (/api/backtest/*) are localhost-only and intentionally absent from template.yaml. There is no AWS task and no deployment for them.
  - Change check (lib/store.js `summaryOf`): backtest run summaries now carry an optional `catalogVersion` (copied from the saved run only when present). Local only: no new or changed table, key, index, TTL, Lambda, schedule, IAM policy, environment variable or route; `template.yaml` and `lambda/` stay unchanged and there is no prod step. Owner spec: `.kiro/specs/score-backtest` (design.md: `summaryOf` copies `catalogVersion`); the backtest list route stays localhost-only.
  - Change check (category-tabs, `.kiro/specs/category-tabs`): the catalog, tabs, Event check and backtest event fields are browser, `src/` and `lib/` changes only. No new or changed table, Lambda, schedule, IAM policy, environment variable or route; `template.yaml` and `lambda/` stay unchanged. Built and checked locally (AWS Emulator and DynamoDB Local) first; nothing to deploy to prod.
  - Deploy note (category-tabs): the Lambdas bundle `data/metrics-catalog.json`, so a later prod deploy must ship the frontend and the Lambdas together; a frontend with a new catalog and Lambdas with the old one would score differently.
  - Change check (admin-console Requirements 18-25, .kiro/specs/admin-console): adds a Cache_Table key capture:log (ring buffer of 200 events, TTL 1 day), per-stock esults inside capture:runs, step fields in capture:progress, an optional xchange field on period records, and routes GET /api/admin/capture/log, GET /api/admin/stocks/:symbol and POST /api/admin/stocks/:symbol/capture (the last Server-only, absent on Lambda). No new table, key schema, index, TTL setting, Lambda, schedule, IAM policy or environment variable; the routes fit the existing ANY /api/{proxy+} route, so 	emplate.yaml needs no change. Deploy note: the Lambdas bundle lib/, so the new lib/market.js ships with them. Built and checked locally first (AWS Emulator and DynamoDB Local); nothing to deploy to prod until Phase 2 is approved.
