# Requirements: AWS-ready architecture, local Podman stack, user accounts (design)

## Introduction

The stock dashboard runs on the developer's PC: an Express server (`server.js`, port 3000) serves the static frontend and the `/api/stock/*` routes. The cache and snapshots are in DynamoDB Local.

This spec makes the app ready for AWS (S3 + CloudFront, Lambda, DynamoDB), runs it locally in Podman containers, and adds user accounts. Work is split into phases:

| Phase | Scope | Status |
|---|---|---|
| **1. Local only** | DynamoDB store (DynamoDB Local in Podman), shared route code, Lambda handler, SAM template checked by deploying it into the official AWS Emulator, GitHub CI tests (no AWS access) | **Implemented**, tested only on the local PC |
| **2. AWS deployment** | Yahoo-from-AWS probe, deploy `prod`, GitHub OIDC deploy pipeline, budget alarm | Probe **done** (owner approved; all probe resources deleted). The rest waits for the owner |
| **3. User accounts** | Sign-up and sign-in with email, password and email OTP; every API call guarded by Cognito; user profile | **Build and test locally** against the official AWS Emulator; Cognito in AWS waits for Phase 2 |

### Decisions made with the owner

- Infrastructure tool: **AWS SAM**.
- Region: **`ap-southeast-7`** (Asia Pacific, Thailand); AWS CLI profile **`my-aws-account`**.
- Environments: **`local`** (PC, Podman, DynamoDB Local) and **`prod`** (AWS, default `*.cloudfront.net` domain). **No `dev` stage.**
- Container runtime on the PC: **Podman** (not Docker Desktop).
- Database: **DynamoDB only** (DynamoDB Local on the PC, Amazon DynamoDB in prod). **SQLite is removed.**
- Repository: **`https://github.com/kungdevz/stock-analyst-dashboard`**.
- Pipeline auth: **GitHub OIDC**, no stored AWS keys.
- Budget alarm: **yes**, alerts to **kungdev.s@gmail.com** (amount: see open points).
- Old routes `/api/stock/:symbol`, `/summary`, `/financials`, `/profile`: **removed** (done).
- **No AWS deployment yet. Test only locally.** Exception approved by the owner: the temporary Yahoo-from-AWS probe (run and deleted).
- **Local stack (owner decision, option 1):** Express on the PC runs the API on real Node.js; DynamoDB Local keeps the data on disk; the official AWS Emulator provides Cognito, KMS and SQS for accounts, and `npm run check:template` deploys `template.yaml` into it as the pre-prod template check. nginx, `sam local` and the fallback Lambda runner are removed. Reason: the emulator's Lambda runtime has no internet access (Yahoo unreachable), is not real Node.js, and does not pick up code-only redeploys.
- **Emulator region: us-east-1** (the emulator's DynamoDB rejects ap-southeast-7). Prod stays in ap-southeast-7.
- Accounts: **invite only**; administrator **kungdev.s@gmail.com**. Page files stay public, all data needs sign-in. Profile: display name + watchlist. Prod email: Cognito through SES directly. Local emulator keeps SigV4 auth on.
- `data/stock-cache.db`: **deleted** (owner approved).

## Glossary

- **Frontend**: `index.html`, `styles.css`, `src/*.js`, `data/metrics-catalog.json`.
- **API**: `/api/stock/:symbol/{full,sector,events,snapshots,quotes}`.
- **Store**: the cache of Yahoo responses plus daily score snapshots.
- **Environment**: `local` (PC) or `prod` (AWS).
- **Local mode** (`npm run dev`): `node server.js` (Express, real Node.js) using DynamoDB Local, and the AWS Emulator for accounts. The only way the app runs on the PC.
- **AWS Emulator**: the official local emulator of the AWS APIs, in Podman on `https://127.0.0.1:9297`.
- **Template check** (`npm run check:template`): `sam build` + `sam deploy` of `template.yaml` into the AWS Emulator, a check of every resource, then the stack is deleted.
- **OTP**: one-time code sent by email as the second sign-in factor.

---

# Phase 1: Local only (implement now)

## Requirement 1: DynamoDB store

**User story:** As a developer, I want the cache and snapshots in DynamoDB everywhere, so local behaves like prod.

**Acceptance criteria**

1. The store SHALL use DynamoDB only: DynamoDB Local in Podman on the PC, Amazon DynamoDB in prod. The SQLite code and the `node:sqlite` dependency SHALL be removed.
2. The store SHALL provide `get`, `put`, `cached`, `saveSnapshot` and `listSnapshots`, and SHALL pass `store-check` against DynamoDB Local.
3. The DynamoDB backend SHALL keep today's freshness rules (`full` 10 min, peers 12–24 h, calendar/dividends 6 h, news 30 min, FX and index charts 6 h), and SHALL set a TTL attribute so expired items can be removed automatically.
4. Items larger than DynamoDB's 400 KB item limit SHALL be stored and returned intact (gzip, then chunks if still too large).
5. The existing score snapshots in `data/stock-cache.db` SHALL be copied once into DynamoDB Local by a migration script before the SQLite file is retired; Yahoo cache entries are not copied (they refill).
6. The store SHALL accept an endpoint override (`DYNAMODB_ENDPOINT`) for DynamoDB Local, and SHALL fail with a clear message if DynamoDB Local is not running.

## Requirement 2: Shared route code and Lambda handler

**User story:** As a developer, I want one copy of the API logic used by both Express and Lambda.

**Acceptance criteria**

1. The route logic SHALL live in one module, used by `server.js` (Express) and `lambda/handler.js` (Lambda).
2. Both entry points SHALL return the same bodies and status codes: 200, 400 (invalid symbol), 404 (unknown symbol or route), 502 (Yahoo unavailable).
3. The Lambda handler SHALL accept API Gateway HTTP API (payload v2) events and return JSON with `cache-control: no-store`.
4. Unhandled errors SHALL return JSON `{ "error": ... }` and be logged without cookies, crumbs or credentials.
5. All existing test suites SHALL keep passing against local mode (Express + DynamoDB Local).
6. Code that runs in Lambda SHALL load on Lambda's Node.js 22: the ES modules in `src/` are marked with `src/package.json` (`"type": "module"`), found by the AWS probe.

## Requirement 3: Local stack in Podman and template check in the AWS Emulator

**User story:** As a developer, I want to run the app on my PC and prove the SAM template deploys, before anything goes to AWS.

**Acceptance criteria**

1. `npm run dev` SHALL start the Podman machine and DynamoDB Local, create the tables if missing, and start `node server.js` on `http://localhost:3000` (frontend and API). It SHALL report whether the AWS Emulator is ready for accounts, without failing when it is not.
2. DynamoDB Local SHALL keep its data on a named volume, so the cache and snapshot history survive restarts.
3. `npm run check:template` SHALL deploy `template.yaml` into the AWS Emulator with `sam build` and `sam deploy`, check every resource (tables with keys, TTL, GSI and point-in-time recovery; function runtime, memory, timeout, architecture and environment; log retention; HTTP API route and integration; site bucket access block, encryption, versioning and policy; CloudFront origins and behaviours), then delete the stack. It SHALL pass before every prod deploy.
4. The template check SHALL use only the emulator's endpoint, keys and CA, with no AWS profile or real credentials in its environment.
5. The stock routes SHALL NOT be served through the emulator's Lambda (no internet, not real Node.js). They are covered by `handler-check` on the PC and by the AWS probe on real Lambda.
6. `sam validate --lint` SHALL pass for `template.yaml`.
7. GitHub CI SHALL use the Docker provided on GitHub-hosted runners; Podman applies only to the PC.
8. No command in Phase 1 SHALL create, change or delete resources in an AWS account.

## Requirement 4: Repository hygiene

**User story:** As the owner, I want the repository to hold only source files.

**Acceptance criteria**

1. `data/stock-cache.db`, `.aws-sam/`, `test/screenshot-*.png` and local env files SHALL be listed in `.gitignore`.
2. `data/stock-cache.db` (currently tracked in git, 17 MB) SHALL be removed from the git index without deleting the local file.

## Requirement 5: GitHub CI tests (no AWS access)

**User story:** As the owner, I want tests to run on every pull request, without GitHub touching AWS.

**Acceptance criteria**

1. A `ci.yml` workflow SHALL run on pull requests and pushes: `npm ci`, the offline tests (`events-check`, `store-check` against a DynamoDB Local service container, `handler-check`) and `sam validate --lint`.
2. The workflow SHALL fail if any check fails.
3. The workflow SHALL NOT use AWS credentials or deploy anything.

## Requirement 6: No behaviour change for users

**Acceptance criteria**

1. All existing test suites (e2e, metrics, docs, history, events, browser, handler) SHALL pass in local mode.
2. The removed legacy routes return 404. (Done.)

---

# Phase 2: AWS deployment (deferred, not started until the owner approves)

## Requirement 7: Yahoo reachability from AWS (first step of Phase 2)

1. WHEN a probe Lambda in `ap-southeast-7` calls the Yahoo chart, quoteSummary (cookie + crumb), fundamentals timeseries, screener and news endpoints for `KBANK.BK` and `TSLA`, THEN each SHALL return HTTP 200 with data.
2. The probe SHALL record cold start, `/full` and `/sector` build times with an empty cache.
3. IF Yahoo blocks AWS, THEN Phase 2 SHALL stop and options SHALL be presented to the owner.
4. The probe stack SHALL be deleted after the measurement.

## Requirement 8: Hosting and API on AWS

1. Frontend in a private S3 bucket per stage, readable only through CloudFront (Origin Access Control); public access blocked; HTTPS only.
2. CloudFront SHALL route `/api/*` to API Gateway (not cached) and everything else to S3; `index.html` not cached.
3. One Lambda (Node.js 22) behind an HTTP API SHALL serve all routes, with permissions only on its own stage's tables.
4. IF `/sector` with an empty cache can exceed the 29-second API Gateway limit, THEN it SHALL return 202 while peers are scored in the background, and the frontend SHALL poll.
5. The prod resources SHALL have names starting `stock-dashboard-prod-` and tags `project=stock-dashboard`, `stage=prod`.
6. Lambda logs SHALL have a retention period (30 days).

## Requirement 9: Deploy pipeline with OIDC

1. A one-time stack SHALL create the GitHub OIDC provider and a deploy role trusted only by `repo:kungdevz/stock-analyst-dashboard` (GitHub environment `prod` only), limited to `stock-dashboard-prod-*` resources.
2. A push to `main` SHALL build and run all offline tests, then wait for approval of the `prod` GitHub environment.
3. After approval it SHALL deploy prod, upload the frontend, invalidate CloudFront and run smoke tests against the prod URL.
4. IF a smoke test fails, THEN the workflow SHALL fail and report it; rollback is a redeploy of the previous commit (documented).
5. Because there is no `dev` stage, the local suites plus `npm run check:template` (Requirement 3) are the required pre-production check before approving a prod deploy.

## Requirement 10: Cost control and operations

1. An AWS Budgets monthly cost budget SHALL email **kungdev.s@gmail.com** at 80% (forecast) and 100% (actual) of the budget amount.
2. `docs/deploy.md` SHALL describe setup, local commands, prod approval, rollback, cost and deleting a stage.

---

# Phase 3: User accounts (local first, on the official AWS Emulator)

## Requirement 11: Invite-only accounts, sign-in with email OTP, and user profile

**User story:** As the administrator, I want to invite people by email, so only they can use the dashboard. As a user, I want my account protected by a password and a code sent to my email, and a saved watchlist that only I can see.

**Acceptance criteria**

1. **Invite only:** self sign-up SHALL be refused. The administrator (**kungdev.s@gmail.com**, Cognito group `admin`) SHALL invite a user by email; the invitation SHALL carry a temporary password valid for 7 days. On first sign-in the user SHALL set a new password meeting the policy (at least 12 characters with upper case, lower case, number and symbol), and SHALL still enter an email OTP before access is granted.
1a. **Administration:** the administrator SHALL list users, resend an invitation, disable, enable and delete users. Disabling or deleting a user SHALL end their sessions at once. The administrator SHALL NOT be able to disable or delete their own account. Non-admins SHALL get 403 on admin routes.
2. **Sign-in:** after a correct email and password, the user SHALL be asked for a one-time code sent by email (email OTP as the second factor). Access SHALL be granted only after a valid code.
3. **OTP rules:** codes SHALL expire (within the app client's authentication session duration, e.g. 3–5 minutes), SHALL be single-use, and repeated failures SHALL be limited.
4. **Forgot password:** a user SHALL reset the password with a code sent to the verified email.
5. **Sign-out:** SHALL end the session and revoke the refresh token; "sign out everywhere" SHALL end all sessions.
6. **Profile:** a signed-in user SHALL view and edit their display name and a watchlist (up to 50 valid symbols), and change their password. Only the administrator deletes accounts; deletion removes the stored profile and sessions.
7. **API protection:** every `/api/*` route except `/api/auth/*` SHALL require a signed-in session backed by a valid Cognito access token and SHALL return 401 otherwise. This includes the stock routes. The API SHALL only return the caller's own profile data, identified by the token, never by a user-supplied ID.
8. **Security:** no client secret in the browser; tokens not kept in `localStorage`; all traffic over HTTPS; email addresses and other personal data SHALL NOT be written to logs.
9. **Local testing:** all flows SHALL run locally against Cognito in the official AWS Emulator, with the same application code as prod. No real email SHALL leave the PC: codes and temporary passwords are captured by a CustomEmailSender trigger into a local SQS queue, which tests and a `mailbox` script read. In prod, Cognito sends email through SES directly, with no trigger.
10. **Same code path:** local and prod SHALL differ only in configuration (endpoint, issuer, pool and client IDs, secret, KMS key), and the server SHALL refuse to run in AWS with the emulator endpoint configured.

---

## Open points

1. **Budget amount:** assumed **US$10/month** unless you choose another amount.
2. **Sender email for OTP (prod only):** which address should send the codes (for example `no-reply@<your-domain>`)? A domain you control is best; a single Gmail address can be used for testing only.
3. **Company rules:** none assumed (no required tags beyond `project` and `stage`, no permission boundary).
