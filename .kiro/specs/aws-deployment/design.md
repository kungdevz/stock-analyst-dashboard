# Design: AWS-ready architecture, local Podman stack, user accounts

## Overview

The same application code runs in two places, plus one template check:

| Mode | Phase | Frontend | API | Store |
|---|---|---|---|---|
| Local (`npm run dev`) | 1 | Express static on :3000 | Express (real Node.js) → `lib/api.js` | DynamoDB Local (Podman, data on disk); accounts in the AWS Emulator |
| AWS `prod` | 2 (deferred) | S3 via CloudFront | CloudFront `/api/*` → API Gateway → Lambda → `lib/api.js` | DynamoDB |

**Template check** (`npm run check:template`, Phase 1): `sam build` + `sam deploy` of `template.yaml` into the AWS Emulator, a check of every resource, then the stack is deleted. It proves the template deploys; it does not serve the app.

**DynamoDB is the only database** (owner decision): DynamoDB Local on the PC, Amazon DynamoDB in prod. SQLite and `node:sqlite` are removed. **Environments are `local` and `prod` only**; there is no `dev` stage.

The core change is splitting `server.js` into framework-free route code (`lib/api.js`), a storage module (`lib/store.js`), and two thin entry points: `server.js` (Express) and `lambda/handler.js` (Lambda).

**Phase 1 is local only.** Nothing in Phase 1 calls AWS or uses the `my-aws-account` credentials; `sam validate --lint`, `sam build` and the template check run on the PC against the emulator.

## Region notes: `ap-southeast-7` (Asia Pacific, Thailand)

Checked against the AWS documentation (endpoint tables in the AWS General Reference and the Cognito Developer Guide):

| Service | Available in ap-southeast-7 | Note |
|---|---|---|
| DynamoDB | Yes | `dynamodb.ap-southeast-7.amazonaws.com` |
| API Gateway (incl. HTTP API data plane) | Yes | Default account throttle there is lower than large Regions (2,500 RPS, burst 1,250); far above this app's needs |
| Cognito user pools | Yes | `cognito-idp.ap-southeast-7.amazonaws.com` |
| Amazon SES | Yes (API) | **But Cognito user pools in Thailand send email through SES in an "Alternate Region": Asia Pacific (Singapore) first, then Mumbai.** With the `DEVELOPER` email setting (required for email OTP), the verified SES identity must be in **Singapore (ap-southeast-1)** and must trust the Cognito service principal of ap-southeast-7 |
| CloudFront | Global | No custom domain, so no ACM certificate in us-east-1 is needed |
| Lambda | Yes | **arm64 verified** by the Yahoo probe (`docs/aws-probe-result.md`). This account allows at most **512 MB** per function and **10 concurrent executions**; the template uses 512 MB |

Other Phase 2 checks:
- ap-southeast-7 is a newer Region. Before deploying, confirm it is enabled for the account (`aws account get-region-opt-status --region-name ap-southeast-7 --profile my-aws-account`).
- AWS Budgets is a global service; if `AWS::Budgets::Budget` cannot be created from ap-southeast-7, the budget stack is deployed in `us-east-1`.

## Architecture

### Phase 2 target (AWS)

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| CF[CloudFront<br/>stock-dashboard-STAGE]
  CF -->|"default: /, /src/*, /data/metrics-catalog.json"| S3[(S3 private bucket<br/>Origin Access Control)]
  CF -->|"/api/*  (no cache)"| AG[API Gateway HTTP API<br/>ap-southeast-7]
  AG --> L[Lambda ApiFunction<br/>Node 22, 512 MB, 29 s]
  L --> C[(DynamoDB Cache, TTL)]
  L --> SN[(DynamoDB Snapshots)]
  L -->|HTTPS| Y[Yahoo Finance]
  L -.async, only if needed.-> W[Lambda SectorWorker]
```

### Phase 1 (local Podman)

```mermaid
flowchart LR
  subgraph PC [Local PC: npm run dev]
    B[Browser :3000] --> EX[Express server.js<br/>real Node.js] --> API[lib/api.js]
    API --> DDL[(dynamodb-local :8000<br/>data on disk)]
    API --> Y[Yahoo Finance over the internet]
    API -.accounts, Phase 3.-> EMU[AWS Emulator :9297<br/>Cognito, KMS, SQS]
  end
  subgraph Check [Local PC: npm run check:template]
    SAM[sam build + sam deploy] --> EMU2[AWS Emulator<br/>CloudFormation: tables, Lambda, HTTP API,<br/>S3, CloudFront] --> DEL[check every resource, delete stack]
  end
```

### Pipelines

```mermaid
flowchart LR
  PR[Pull request / push] --> CI["ci.yml (Phase 1): npm ci, offline tests,<br/>store-check vs DynamoDB Local service, sam validate --lint<br/>NO AWS credentials"]
  M[Push to main] -.Phase 2.-> D1[deploy.yml: build + offline tests]
  D1 -.-> AP{prod approval}
  AP -.-> PROD[deploy prod + upload + invalidate + smoke]
```

## Components and interfaces (Phase 1)

### 1. `lib/api.js` (CommonJS)

Holds everything in `server.js` except Express wiring: the Yahoo client (`getYahooAuth`, `yahooGet`, `yahooPost`), `fetchChart`, `resolveChart`, `fetchTimeseries`, `fetchSummary`, `fxToUSD`, `buildFull`, `sectorPeers`, `fetchCalendar`, `fetchCorporateActions`, `fetchNews`.

```js
createApi({ store, logger, fetchImpl? }) => {
  full(symbol), sector(symbol), events(symbol), snapshots(symbol), quotes(symbol)
}  // each returns { status, body } and never throws
```

- `validSymbol` and the 400 / 404 / 502 mapping move here, so both entry points behave identically.
- `fetchImpl` (optional) lets tests replace Yahoo calls with saved fixtures, so `handler-check` runs offline.
- `src/metrics.js` is still loaded once with `import()`.
- Yahoo cookie + crumb stay in module memory (reused for 30 minutes on a warm Lambda, as today).

### 2. `lib/store.js`: DynamoDB store

```js
createStore({ endpoint = process.env.DYNAMODB_ENDPOINT, tables }) => {
  get(key, maxAgeMs)          // object | null
  put(key, obj, ttlSeconds)   // obj
  cached(key, maxAgeMs, fn)
  saveSnapshot({ symbol, day, name, sector, region, health, scores })
  listSnapshots(symbol)       // [{ day, health, scores }] sorted by day
}
```

- One implementation on AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`), `DYNAMODB_ENDPOINT` override for DynamoDB Local. Locally the SDK uses dummy credentials (`AWS_ACCESS_KEY_ID=local`), never the `my-aws-account` profile. If DynamoDB Local is not reachable, the server stops at start-up with "DynamoDB Local is not running: run `podman compose up -d dynamodb`".

**Migration (one-off):** `scripts/migrate-sqlite-snapshots.mjs` copies the `score_snapshots` rows from `data/stock-cache.db` into DynamoDB Local (idempotent `PutItem`), prints the count, and is deleted together with the SQLite code afterwards. The `http_cache` rows are not copied; they refill from Yahoo.

**Large items.** Measured `/full` sizes: JSON 222–295 KB, gzip 48–79 KB for AH, KBANK, PTT, TSLA and AAPL, so every value fits one item after gzip; chunking stays as a safety net (tested with a 977 KB incompressible value). Rule: gzip every value; if the compressed size is ≤ 350 KB store one item (`sk = 'v'`); otherwise split into `chunk#N` items plus a `meta` item and read them back with one `Query`. Task 1.4 measures the other stocks.

**Store failures** (throttling, timeouts) are logged and the request continues without the cache; a request never fails only because the cache is down.

### 3. `server.js` (thin Express wrapper)

Static files from the repo root plus `/api/stock/:symbol/:route` → `api[route](symbol)`, using DynamoDB Local. Legacy routes are already removed.

### 4. `lambda/handler.js`

```js
exports.handler = async (event) => {
  // HTTP API v2: event.rawPath = /api/stock/KBANK/full
  // -> api[route](symbol) -> { statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body }
}
```

Store and api objects are created once, outside the handler.

### 5. `template.yaml` (SAM, validated and run locally in Phase 1; deployed in Phase 2)

Parameters: `Stage` (`prod`; `local` is used only by the template check in the AWS Emulator), `Architecture` (`arm64` | `x86_64`).

| Resource | Key settings |
|---|---|
| `ApiFunction` | Node.js 22, 512 MB (account limit), 29 s, handler `lambda/handler.handler`, env `CACHE_TABLE`, `SNAPSHOT_TABLE`, `SESSIONS_TABLE`, `USERS_TABLE`; `DynamoDBCrudPolicy` on its four tables only |
| `ApiFunctionLogGroup` | retention 30 days |
| `HttpApi` | one route, `ANY /api/{proxy+}` (stock, auth, profile and admin routes; the function routes and guards) |
| `CacheTable` | on-demand, `pk` (S) + `sk` (S), TTL attribute `ttl` |
| `SnapshotsTable` | on-demand, `symbol` (S) + `day` (S) |
| `SessionsTable` | on-demand, `sessionId` (S), GSI `byUser` on `userId` (keys only), TTL `ttl`, SSE |
| `UsersTable` | on-demand, `userId` (S), point-in-time recovery, SSE, retained on stack delete |
| `SiteBucket` | private, block public access, SSE-S3, versioning |
| `SiteOAC` + bucket policy | only this distribution can read |
| `Distribution` | default → S3 (CachingOptimized, redirect to HTTPS); `/api/*` → HttpApi (CachingDisabled, AllViewerExceptHostHeader); root `index.html` |
| `SectorWorker` (only if needed) | handler `lambda/sector-worker.handler`, 120 s |

Outputs: `SiteUrl`, `BucketName`, `DistributionId`, `ApiUrl`. Tags: `project=stock-dashboard`, `stage=${Stage}`. `samconfig.toml` holds one `prod` profile with `region = "ap-southeast-7"` and `profile = "my-aws-account"` (used only in Phase 2).

### 6. Local Podman stack

**Runtime:** Podman on Windows runs a Linux VM (`podman machine`) on **Hyper-V** (owner choice; set with `provider = "hyperv"` in `%APPDATA%\containers\containers.conf`). Creating, starting and stopping a Hyper-V machine needs admin rights or membership of the "Hyper-V Administrators" group. Compose files run with `podman compose` or the `docker-compose` binary.

`compose.yaml`:

| Service | Image | Purpose |
|---|---|---|
| `dynamodb` | `docker.io/amazon/dynamodb-local` | :8000, `-sharedDb`, data in the named volume `ddb-data` (survives restarts) |
| `aws-emulator` | `localhost/aws-emulator:latest`, built from `infra/aws-emulator/Dockerfile` (the official Dockerfile) | `127.0.0.1:9297`, 1 GiB; Cognito, KMS, SQS for accounts, and CloudFormation for the template check |

**Local tables** are created by `store.ensureTables()` when the server starts with `DYNAMODB_ENDPOINT` set; there is no separate `table-init` container. Prod tables come only from `template.yaml`.

**Running compose with Podman on this PC:** until the Windows session includes the "Hyper-V Administrators" group (sign out and in once), `podman compose` cannot read the Hyper-V machine state. `docker-compose` with `DOCKER_HOST=npipe:////./pipe/docker_engine` talks to Podman's Docker-compatible API and works regardless; `scripts/dev.mjs` uses that form.

**`npm run dev`** (`scripts/dev.mjs`): `podman machine start` (if stopped) → `docker-compose up --detach dynamodb` → wait for DynamoDB Local → report whether the AWS Emulator is ready (health check, `env.auth.local.json`) without failing → `node server.js` on :3000.

**AWS Emulator after each start** (state is in memory; its keys change every start): the owner copies `ca.pem` and `emulator_credentials` out of the container as ASCII (commands in `compose.yaml`; mounting the folder fails under Podman with "Operation not permitted"), then runs `npm run seed:auth`. All emulator calls use **us-east-1**: the emulator's DynamoDB rejects ap-southeast-7 with `UnrecognizedClientException`, and AWS's guidance is one Region per emulator. `lib/aws-local.js` holds the emulator settings (endpoint, keys, CA, region) for every local script.

**`npm run check:template`** (`scripts/check-template.mjs`): deletes any old `stock-dashboard-local` stack, runs `sam build` and `sam deploy` (`Stage=local`) with only the emulator's endpoint, keys and CA in the environment (AWS profile and real keys removed), then checks: stack outputs; the four tables (keys, on-demand, TTL, GSI `byUser`, point-in-time recovery); the function (name, `nodejs22.x`, handler, 512 MB, 29 s, arm64, table env vars); log retention 30 days; the HTTP API route, its proxy integration with payload 2.0, and a 404 for an unknown route; the site bucket (public access block, SSE, versioning, policy limited to this distribution); the distribution (site and api origins, `/api/*` uncached, redirect to HTTPS, `index.html`). It deletes the stack afterwards (`--keep` leaves it).

**Why the emulator does not run the stock API** (tested 2026-11-30, `sam deploy` of a test stack into the emulator):
- Its Lambda runtime has no internet access: `fetch` to Yahoo fails with `ENOTFOUND`, while the container itself reaches Yahoo.
- It is not real Node.js: it reports v22.0.0 but lacks APIs such as `AbortSignal.timeout`.
- After a code-only change, `sam deploy` reports "No changes" and the function keeps the old code. The template check therefore always deploys a fresh stack.

The stock routes are covered instead by `handler-check` (the Lambda handler on the PC) and by the Phase 2 probe on real Lambda (`docs/aws-probe-result.md`). nginx, `sam local start-api` and the fallback runner `scripts/local-lambda.mjs` were removed: `sam local` never worked with Podman here (SAM's Docker client got `RemoteDisconnected` on `inspect_image` from the Podman pipe), and Express already serves the same frontend and API.

**Prerequisites:** Hyper-V enabled (Windows 11 Pro), Podman with a Hyper-V `podman machine`, `docker-compose`, AWS SAM CLI, and the `aws-emulator` image.

**GitHub CI** keeps using the Docker that GitHub-hosted runners provide (DynamoDB Local as a service container); Podman is only for the PC.

### 7. `ci.yml` (GitHub Actions, Phase 1, no AWS)

```
on: pull_request, push
jobs.test:
  services: dynamodb (amazon/dynamodb-local)
  steps: checkout → setup-node 22 → npm ci → events-check → store-check → handler-check
         → setup-sam → sam validate --lint
  permissions: contents: read   (no id-token, no AWS credentials)
```

## Data models (Phase 1 tables, same locally and on AWS)

**Cache** (`stock-dashboard-prod-cache` on AWS; `stock-dashboard-local-cache` in DynamoDB Local)

| Attribute | Type | Notes |
|---|---|---|
| `pk` | S | cache key (`full2:KBANK.BK`, `peers2:th:Energy`, `news2:AAPL`, …) |
| `sk` | S | `v`, or `meta` / `chunk#N` |
| `fetchedAt` | N | ms; freshness check uses `maxAgeMs` |
| `ttl` | N | epoch seconds; fetchedAt + longest lifetime for that key type + 1 day |
| `z` | B | gzip JSON |
| `chunks` | N | on `meta` only |

**Snapshots** (`stock-dashboard-prod-snapshots` / `stock-dashboard-local-snapshots`): `symbol` (S, partition), `day` (S, sort, `YYYY-MM-DD`), `name`, `sector`, `region`, `health` (N), `scores` (M).

## Phase 2 additions (deferred)

- **Probe** (`infra/probe/`): first step, checks Yahoo from ap-southeast-7 and measures timings; deleted afterwards.
- **Frontend upload** (`scripts/upload-frontend.mjs`): uploads only frontend files with content types; `index.html` `no-cache`, others `max-age=300`; invalidates `/*`.
- **Sector background scoring** (only if `/sector` can exceed ~25 s): `/sector` returns `202 { status: 'pending', retryAfter: 3 }`, `SectorWorker` fills the cache, the page polls every 3 s for up to 90 s.
- **GitHub OIDC** (`infra/github-oidc.yaml`): OIDC provider + deploy role trusted only for `repo:kungdevz/stock-analyst-dashboard:environment:prod`; permissions limited to `stock-dashboard-prod-*` resources.
- **`deploy.yml`**: `build-test` → `deploy-prod` (environment `prod` with required reviewer, OIDC, `sam deploy --config-env prod`, upload, invalidate, smoke). With no `dev` stage, the reviewer approves only after the local suites and `npm run check:template` have passed.
- **Budget** (`infra/account.yaml`): `AWS::Budgets::Budget`, monthly cost, amount US$10 (open point), notifications at 80% forecast and 100% actual to **kungdev.s@gmail.com**.

---

## Phase 3 design: user accounts with email, password and email OTP

### Approach

- **Amazon Cognito user pool** (Essentials plan). In prod it runs in ap-southeast-7. Locally it runs in the **official AWS Emulator** (Podman container, `localhost/aws-emulator:latest`, port 9297, HTTPS with its own CA).
- **Our own sign-in pages** (plain ES modules, no bundler). The backend calls the Cognito API directly: `SignUp`, `ConfirmSignUp`, `InitiateAuth`, `RespondToAuthChallenge`, `ForgotPassword`, `ConfirmForgotPassword`, `RevokeToken`, `GlobalSignOut`.
- **Backend-for-frontend (BFF) session.** The browser holds only an `HttpOnly` cookie. Cognito tokens and the client secret stay on the server.
- **Every `/api/*` route requires a signed-in session**, except `/api/auth/*`. This covers all stock routes as well as `/api/me/*` and `/api/admin/*`.
- **Invite only.** Self sign-up is off (`AllowAdminCreateUserOnly`). The administrator, **kungdev.s@gmail.com** (Cognito group `admin`), invites users by email. Cognito emails each invitee a temporary password, and the first sign-in must set a new one.
- **Profile:** display name and a saved watchlist.
- **Prod email:** Cognito sends through the SES identity directly. The CustomEmailSender trigger exists only in the local pool.
- **Emulator locally:** keeps SigV4 auth on. The owner copies `ca.pem` and `emulator_credentials` after each emulator start.

Managed login (Cognito-hosted pages) is not used. AWS Emulator's fidelity manifest has 0 tests for `/oauth2/authorize`, `/login`, the code exchange and `/logout`. It has 144 tests for `InitiateAuth`, 18 for `RespondToAuthChallenge` and 6 for JWKS. Calling the API directly keeps local and prod on the same code path.

### Verified on AWS Emulator (`test/probe-cognito-otp.mjs`, 35/35 checks pass)

| Step | Result |
|---|---|
| CustomEmailSender Lambda (nodejs22.x) + KMS key + SQS queue created in the emulator | Lambda reaches `Active`. The emulator really invokes it, and it decrypts `request.code` with KMS |
| Self sign-up with `AllowAdminCreateUserOnly` | `SignUp` refused with `NotAuthorizedException` |
| Invite (`AdminCreateUser`, `email_verified=true`) | user `FORCE_CHANGE_PASSWORD`; 12-character temporary password arrives on trigger `CustomEmailSender_AdminCreateUser`; inviting the same email again gives `UsernameExistsException`; `MessageAction: RESEND` sends a new temporary password and the old one stops working |
| First sign-in | temporary password gives `NEW_PASSWORD_REQUIRED`; a weak new password is refused. **The emulator then returns tokens without asking for the email OTP.** The backend therefore revokes those tokens and signs in again with the new password, which asks for the OTP (checked) |
| Groups | `cognito:groups: ["admin"]` is present in the access token |
| Password sign-in with MFA `ON` (EMAIL_OTP) | **returns `MFA_SETUP` until `AdminSetUserMFAPreference` sets email MFA as preferred**; after that it returns `EMAIL_OTP` |
| Email OTP | 8 digits, trigger `CustomEmailSender_Authentication`; wrong code gives `CodeMismatchException`, the same session then accepts the real code, a reused code is rejected |
| Tokens | issuer `https://127.0.0.1:9297/<poolId>`; discovery and `/.well-known/jwks.json` served; `aws-jwt-verify` verifies ID and access tokens; tampered token rejected |
| Refresh, revoke | refresh gives a new access token without OTP; after `RevokeToken` the refresh token and its access tokens are rejected |
| ForgotPassword | code (6 digits) on trigger `CustomEmailSender_ForgotPassword`; new password then needs OTP again |
| GlobalSignOut | access and refresh tokens both rejected afterwards |

Emulator constraints found:
- All state is in memory, and the signing keys change on every restart. A seed script recreates the auth resources each time.
- Mounting `~/.aws/emulator` into the container fails (`Operation not permitted`). The owner copies `ca.pem` and `emulator_credentials` out after each start (owner decision: keep SigV4 auth on).
- Files written by Windows PowerShell `>` are UTF-16. Code that reads them must handle that, or the copy must use `Set-Content -Encoding ascii`.

### Components

```mermaid
flowchart LR
  B[Browser<br/>sign-in pages + dashboard] -->|cookie sd_session| API[lib/api.js<br/>auth routes + session guard]
  API -->|Cognito API| UP[Cognito user pool<br/>prod: ap-southeast-7<br/>local: AWS Emulator :9297]
  UP -->|prod| SES[SES identity in ap-southeast-1]
  UP -->|local| CES[CustomEmailSender Lambda] --> KMSd[KMS decrypt] --> SQS[(SQS codes queue)]
  API --> SESS[(DynamoDB Sessions, TTL)]
  API --> USERS[(DynamoDB Users)]
  API --> KMS[KMS: encrypt refresh tokens]
```

| Component | Settings |
|---|---|
| **User pool** | Essentials; `UsernameAttributes: [email]`; `AutoVerifiedAttributes: [email]`; `AdminCreateUserConfig: { AllowAdminCreateUserOnly: true, UnusedAccountValidityDays: 7 }`; group `admin`; password min 12 with upper, lower, number, symbol; MFA `ON` with email OTP only; account recovery by verified email; deletion protection in prod |
| **Email delivery** | prod: `EmailSendingAccount: DEVELOPER` with the SES identity in ap-southeast-1 (Alternate Region for Thailand pools); no Lambda trigger; SES starts in sandbox, so invitees must be verified in SES until production access is granted. Local: CustomEmailSender trigger posts codes and temporary passwords to an SQS queue; no email leaves the PC |
| **App client** | confidential (`GenerateSecret: true`); flows `ALLOW_USER_PASSWORD_AUTH`, `ALLOW_REFRESH_TOKEN_AUTH`; `PreventUserExistenceErrors: ENABLED`; token revocation on; access/ID 60 min, refresh 7 days, auth session 3 min. Every call sends `SECRET_HASH` |
| **Secrets** | prod: client secret in SSM SecureString, read once per Lambda cold start. Local: `env.auth.local.json` written by the seed script (gitignored) |
| **Refresh token encryption** | KMS `Encrypt`/`Decrypt` with a dedicated key; locally the emulator's KMS, so the code is the same |

### Configuration (same code, different values)

| Variable | Local | Prod |
|---|---|---|
| `COGNITO_ENDPOINT` | `https://127.0.0.1:9297` | unset (SDK default) |
| `COGNITO_ISSUER` | `https://127.0.0.1:9297/<poolId>` | `https://cognito-idp.ap-southeast-7.amazonaws.com/<poolId>` |
| `COGNITO_POOL_ID`, `COGNITO_CLIENT_ID` | from `env.auth.local.json` | template outputs |
| `COGNITO_CLIENT_SECRET` | from `env.auth.local.json` | SSM parameter name |
| `SESSION_KMS_KEY_ID` | emulator key ARN | template key |
| `NODE_EXTRA_CA_CERTS` | path to the emulator `ca.pem` (ASCII) | unset |

JWKS URL is always `${COGNITO_ISSUER}/.well-known/jwks.json`. The server refuses to start in AWS (`AWS_LAMBDA_FUNCTION_NAME` set) if `COGNITO_ENDPOINT` points at 127.0.0.1.

### Auth routes (in `lib/api.js`)

All take and return JSON. Errors are generic so they do not reveal whether an email exists.

| Route | Cognito calls | Result |
|---|---|---|
| `POST /api/auth/signin` `{email, password}` | `InitiateAuth USER_PASSWORD_AUTH` | stores the Cognito `Session` server-side in a pending item (3-min TTL), sets the `sd_pending` cookie. Returns `{ next: 'otp' }` for `EMAIL_OTP`, or `{ next: 'new-password' }` for `NEW_PASSWORD_REQUIRED` (first sign-in with the invitation's temporary password). If Cognito returns `MFA_SETUP`, calls `AdminSetUserMFAPreference` and retries once |
| `POST /api/auth/new-password` `{newPassword}` | `RespondToAuthChallenge NEW_PASSWORD_REQUIRED` | if Cognito answers with `EMAIL_OTP`, `{ next: 'otp' }`. If it answers with tokens (the emulator does), the backend revokes them, signs in again with the new password and returns `{ next: 'otp' }` |
| `POST /api/auth/otp` `{code}` | `RespondToAuthChallenge EMAIL_OTP` | creates the session, sets `sd_session`, clears `sd_pending`, `{ ok: true }`. **This is the only place a session is created** |

A request for the wrong step (the code before the new password, or the reverse) answers 409 with `next` and keeps the pending sign-in. Unknown `/api/auth/*`, `/api/me*` and `/api/admin/*` routes answer 404. Request bodies are JSON, at most 16 KB.
| `POST /api/auth/forgot` `{email}` | `ForgotPassword` | `{ next: 'reset' }` (always, even for unknown emails) |
| `POST /api/auth/reset` `{email, code, password}` | `ConfirmForgotPassword` | `{ next: 'signin' }` |
| `POST /api/auth/signout` | `RevokeToken` | deletes the session, clears the cookie |
| `POST /api/auth/signout-all` | `GlobalSignOut` | deletes all of the user's sessions |
| `GET /api/auth/session` | none | `{ signedIn, email, isAdmin }` for the page header |
| `GET /api/me`, `PUT /api/me` `{displayName, watchlist}` | none (Users table) | profile. `displayName` up to 60 characters; `watchlist` up to 50 symbols, each checked with `validSymbol`, duplicates removed |
| `POST /api/me/password` `{old, new}` | `ChangePassword` | `{ ok: true }` |

**Admin routes** require `admin` in the verified access token's `cognito:groups`; otherwise they return 403.

| Route | Cognito calls | Result |
|---|---|---|
| `GET /api/admin/users` | `ListUsers` | email, status, created date, enabled |
| `POST /api/admin/users` `{email}` | `AdminCreateUser` (`email_verified=true`, `DesiredDeliveryMediums: [EMAIL]`), then `AdminSetUserMFAPreference` | invitation sent; 409 if the email already exists |
| `POST /api/admin/users/resend` `{email}` | `AdminCreateUser` with `MessageAction: RESEND` | new temporary password sent; only for users still in `FORCE_CHANGE_PASSWORD` |
| `POST /api/admin/users/disable`, `/enable` `{email}` | `AdminDisableUser` + `AdminUserGlobalSignOut` / `AdminEnableUser` | user can no longer sign in; their sessions are deleted |
| `DELETE /api/admin/users` `{email}` | `AdminDeleteUser` | deletes the Cognito user, their profile and sessions |

Admins cannot disable or delete themselves, so at least one admin always remains. Users cannot delete their own account; the admin does it.

**Admin bootstrap:** the seed script (local) and `scripts/bootstrap-admin.mjs` (prod, run once by the owner in Phase 2) invite **kungdev.s@gmail.com** and add it to the `admin` group. Locally the temporary password appears in `npm run mailbox`.

The backend's IAM role in prod needs `cognito-idp:` `AdminCreateUser`, `AdminSetUserMFAPreference`, `AdminDisableUser`, `AdminEnableUser`, `AdminUserGlobalSignOut`, `AdminDeleteUser` and `ListUsers` on this pool only, plus `kms:Encrypt`/`kms:Decrypt` on the session key.

### Session guard

- Cookies: `sd_session` holds a random 256-bit session ID, set with `HttpOnly; Secure; SameSite=Lax; Path=/api`. `sd_pending` uses the same flags with a 3-min max age. Chrome accepts `Secure` cookies on `http://localhost`.
- **Sessions table** (`stock-dashboard-${Stage}-sessions`): `sessionId` (pk), `userId` (Cognito `sub`), `email`, encrypted refresh token, `accessToken`, `accessExp`, `createdAt`, `ttl` = 7 days. A GSI on `userId` supports sign-out-all.
- On each `/api/*` request outside `/api/auth/*`, the guard:
  1. loads the session;
  2. if the access token has expired, refreshes it (`REFRESH_TOKEN_AUTH`) and stores the new one;
  3. verifies the access token with `aws-jwt-verify` (issuer, `client_id`, `token_use=access`, expiry);
  4. on any failure, returns `401 { error: 'signin required' }` and clears the cookie.
- Verified tokens are cached in memory per session until `accessExp`, so a stock request does not call KMS or Cognito each time. The session item is still read on every request, so deleting it (sign-out, admin disable or delete) takes effect at once.
- **CSRF:** `SameSite=Lax`, and every `POST`/`PUT`/`DELETE` must carry an `Origin` header equal to the site origin.
- The user is identified only from the session (`sub`), never from a request field.
- Session and pending items are stored under `sha256(cookie value)`, so a copy of the table cannot be replayed as cookies.
- `CSRF` check: the `Origin` header must equal `SITE_ORIGIN` when set (required in prod: CloudFront does not forward `Host`), otherwise the request's own host. A missing `Origin` on POST/PUT/DELETE is refused.
- If sign-in is not configured (no `COGNITO_*` env and no `env.auth.local.json`), every `/api` route answers 503: fail closed.
- `server.js` serves only `/`, `index.html`, `styles.css`, `src/` and `data/metrics-catalog.json`, the same files as the S3 site bucket. `HttpApi` has one route, `ANY /api/{proxy+}`.

### Frontend

- `src/auth.js` adds the sign-in views (sign in, OTP, set new password on first sign-in, forgot, reset) to `index.html`. The views are plain DOM with no new libraries. There is no sign-up view; the sign-in view says accounts are by invitation.
- **Watchlist:** a star button next to the symbol adds or removes it; the watchlist shows as a list of links above the search box and is saved with `PUT /api/me`.
- **Users page** (admins only, shown when `isAdmin`): invite by email, list users with status, resend invitation, disable, enable, delete.
- On load the page calls `GET /api/auth/session`. When signed out it shows the sign-in view; when signed in it shows the dashboard. Any 401 from an API call switches back to the sign-in view.
- The header shows the email, plus a Sign out button and a Sign out everywhere button.
- The page files stay public; only data is protected (owner decision).

### Local stack additions

| Piece | Purpose |
|---|---|
| `infra/aws-emulator/Dockerfile` | official Dockerfile (amazonlinux 2023-minimal + AWS Emulator RPM) |
| `compose.yaml` service `aws-emulator` | `-p 9297 -t off`, `127.0.0.1:9297:9297`, 1 GiB memory |
| `scripts/seed-auth.mjs` | idempotent; after each emulator start creates the KMS keys, SQS codes queue, IAM role, CustomEmailSender Lambda, user pool, `admin` group and client, and invites kungdev.s@gmail.com as admin; writes `env.auth.local.json` |
| `scripts/dev-mailbox.mjs` | prints codes and temporary passwords from the SQS queue for manual testing (`npm run mailbox`) |
| `test/lib/session.mjs` | invites (or reuses) a test user with the admin API calls, completes first sign-in and OTP through `/api/auth/*` with codes read from SQS, and returns the `sd_session` cookie; used by every existing suite and set as a cookie in puppeteer |

Locally, the auth code runs in Express on the PC and reaches the emulator at `https://127.0.0.1:9297` (us-east-1), with the emulator CA from `lib/aws-local.js`.

### Sequence: sign-in

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as lib/api.js
  participant C as Cognito (emulator or AWS)
  participant M as Email (SQS locally, SES in prod)
  B->>A: POST /api/auth/signin {email, password}
  A->>C: InitiateAuth USER_PASSWORD_AUTH + SECRET_HASH
  C->>M: 8-digit code
  C-->>A: ChallengeName EMAIL_OTP, Session
  A-->>B: Set-Cookie sd_pending, {next: otp}
  B->>A: POST /api/auth/otp {code}
  A->>C: RespondToAuthChallenge EMAIL_OTP
  C-->>A: ID, access, refresh tokens
  A->>A: verify tokens (JWKS), encrypt refresh token (KMS), save session
  A-->>B: Set-Cookie sd_session (HttpOnly), {ok}
  B->>A: GET /api/stock/KBANK.BK/full (cookie)
  A-->>B: 200
```

### Data model

**Users** (`stock-dashboard-${Stage}-users`): `userId` (S, Cognito `sub`, pk), `displayName` (S), `watchlist` (L of S, up to 50 symbols), `createdAt`, `updatedAt`. The email stays in Cognito and the session item only.

### Tests

| Test | Checks |
|---|---|
| `test/auth-check.mjs` (emulator) | self sign-up refused, admin invites, first sign-in with temporary password sets a new password and still needs the OTP, wrong and right OTP, non-admin gets 403 on `/api/admin/*`, disabled user loses access at once, watchlist validation, every stock route 401 without a cookie and 200 with one, refresh after access expiry (short token lifetime in the seed), sign out, sign out everywhere, forgot and reset password, CSRF `Origin` check, no email or code in server logs |
| `test/auth-ui-check.mjs` (puppeteer) | admin invites a user on the Users page; the user signs in with the temporary password, sets a new one, enters the OTP, stars a symbol, sees it in the watchlist after reload, signs out |
| existing suites | unchanged checks, run with the cookie from `test/lib/session.mjs` |
| `handler-check.mjs` | guard returns 401 through the Lambda handler |

Final checks against real Cognito and SES happen in prod after Phase 2 is approved (no `dev` stage). Behaviour to re-check there: whether real Cognito also returns `MFA_SETUP` before the MFA preference is set (the code handles both cases), and the OTP length.

### Security checklist (accounts)

- No client secret or Cognito token readable by browser JavaScript.
- HTTPS in prod; CloudFront security headers (CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`).
- No emails, codes, passwords or tokens in logs. The codes queue exists only locally.
- Generic errors; `PreventUserExistenceErrors` on.
- Attempt limits: Cognito's own; API Gateway stage throttle on `/api/auth/*`.

---

## Error handling

- Yahoo failures in `/full` and `/events`: partial data plus `warnings[]`, partial `/full` not cached (unchanged).
- Store failures: log and continue without cache.
- Lambda timeout (AWS): API Gateway 503; the page already shows the error panel with Retry.

## Testing strategy

| Test | Phase 1 where | Checks |
|---|---|---|
| `store-check.mjs` | PC (DynamoDB Local), CI | put/get, expiry, 1 MB round trip, chunking, snapshot order |
| `handler-check.mjs` | PC, CI | Lambda handler with sample events: 200/400/404, unknown route, headers, cache via DynamoDB Local; Yahoo replaced by fixtures |
| `events-check.mjs` | PC, CI | unchanged |
| e2e, metrics, docs, history, browser | PC: local mode | all read `BASE_URL` |
| `seed-auth-check.mjs` | PC, AWS Emulator | seeded pool is invite only, admin in group, mailbox, first sign-in with new password + OTP, token verification |
| `npm run check:template` | PC, AWS Emulator | `template.yaml` deploys and every resource matches (see component 6) |
| Probe, smoke tests on `prod` | Phase 2 | deferred |

## Alternatives considered

- **Terraform + LocalStack** instead of SAM: closer AWS emulation, more setup. Not chosen.
- **Docker Desktop or Finch** instead of Podman: officially supported by `sam local`, but the owner chose Podman, and `sam local` is no longer used.
- **Running the whole stack in the AWS Emulator** (`sam deploy` of the app, API through the emulator's Lambda): tried and rejected. The emulator's Lambda has no internet access, is not real Node.js, and ignores code-only redeploys. The emulator is used for accounts and for the template check only.
- **Tables in the emulator's DynamoDB** instead of DynamoDB Local: rejected; the emulator keeps data in memory, so the cache and snapshot history would be lost on every restart.
- **Lambda Function URL** instead of API Gateway: no 29 s limit, but harder to route behind CloudFront securely. Kept as a fallback if `/sector` timing is a problem.
- **Cognito managed login (hosted pages)** instead of our own sign-in pages: less UI code, but AWS Emulator has no fidelity tests for the authorize, login, code-exchange and logout flow, so it could not be tested locally. Not chosen.
- **Amplify JS in the browser**: needs a bundler and keeps tokens in the browser. Not chosen.
- **Local Cognito substitutes**: LocalStack (Cognito needs a paid plan), cognito-local (no email MFA), our own local password store (a second auth path to keep in step with Cognito). Not chosen; the official AWS Emulator is used.

## Note 2026-12-03 from admin-console
A later deploy needs the Admin API read routes (`GET /api/admin/system`, `/capture`, `/jobs`, `/tracked`, and `POST /api/admin/capture/resume/clear`) served by the Lambda handler, plus a capture trigger such as the scheduled `CaptureFunction`, because `POST /api/admin/capture/run` is not served on Lambda. There is no `template.yaml` change in this feature (admin-console); the routes ride on the existing proxy route to the API function.
