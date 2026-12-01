# Stock Analyst Dashboard

A web dashboard for analyzing stocks with Yahoo Finance data: price charts, key financial metrics, health scores for 104 catalog metrics with history and sector rank, company description, and upcoming and recent events.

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

## Project structure

```
index.html, styles.css     Front end entry point and styles
glossary.html              Every metric: formula, Yahoo inputs, scoring rule and its source
src/                       Dashboard, charts, metrics, metric docs, events (ES modules)
data/metrics-catalog.json  Metric definitions and scoring
server.js                  Express: static files + API on :3000
lib/api.js                 Route code shared by Express and Lambda (Yahoo client, scoring)
lib/store.js               DynamoDB store (cache, snapshots, sessions, users)
lib/aws-local.js           AWS Emulator connection settings (local only)
lambda/handler.js          Lambda entry point (API Gateway HTTP API)
template.yaml              SAM template (S3 + CloudFront, Lambda + HTTP API, DynamoDB)
compose.yaml               DynamoDB Local and AWS Emulator containers
scripts/                   dev, seed-auth, mailbox, check-template
infra/aws-emulator/        Emulator Dockerfile and its local email-code Lambda
test/                      Check scripts (node test/<file>.mjs)
docs/                      Metric audit notes, AWS probe result
```

## Tests

Each check is a script in `test/`, run with `node test/<file>.mjs`. Most read `BASE_URL` (default `http://localhost:3000`).

| Script | Needs |
|---|---|
| `store-check`, `handler-check` | DynamoDB Local |
| `events-check` | nothing (fixtures) |
| `e2e-check`, `docs-check`, `metrics-check`, `history-check`, `browser-check` | running server and the AWS Emulator: every `/api/stock` route needs a session, which `test/lib/session.mjs` gets for a reusable test user; `browser-check` needs Chrome (`CHROME_PATH`) |
| `auth-check` | DynamoDB Local and the AWS Emulator; starts its own server |
| `seed-auth-check` | AWS Emulator after `npm run seed:auth` |

Every `/api` route except `/api/auth/*` needs a signed-in session. Accounts are invite only; see `.kiro/specs/aws-deployment/design.md` (Phase 3).

## License

MIT
