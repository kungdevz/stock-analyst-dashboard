# Stock Analyst Dashboard

A web dashboard for analyzing stocks. It shows price data, key financial metrics, charts, and metric scores, and lets you compare stocks. A local Express server fetches data from Yahoo Finance and caches it in SQLite.

## Requirements

- Node.js 22.5 or newer (the server uses the built-in `node:sqlite` module)
- npm

## Setup

```bash
npm install
```

Create a `.env` file in the project root (it is git-ignored):

```env
PORT=3000
YAHOO_BASE=https://query1.finance.yahoo.com/v10/finance
USE_DATA_FILES=false
```

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Port for the API server | `3000` |
| `YAHOO_BASE` | Yahoo Finance API base URL | `https://query1.finance.yahoo.com/v10/finance` |
| `USE_DATA_FILES` | Development flag for data source and N/A display | none |

## Run

Start the API server:

```bash
node server.js
```

Serve the front end (http://localhost:8080):

```bash
npm start
```

## API

| Endpoint | Description |
|---|---|
| `GET /api/stock/:symbol` | Basic stock data |
| `GET /api/stock/:symbol/quotes` | Quotes |
| `GET /api/stock/:symbol/summary` | Summary |
| `GET /api/stock/:symbol/financials` | Financial statements |
| `GET /api/stock/:symbol/profile` | Company profile |
| `GET /api/stock/:symbol/full` | Combined data |
| `GET /api/stock/:symbol/sector` | Sector information |
| `GET /api/stock/:symbol/snapshots` | Stored daily score snapshots |

## Project structure

```
index.html, styles.css   Front end entry point and styles
server.js                Express API, Yahoo Finance client, SQLite cache
src/                     Dashboard, charts, metrics, rendering, validation
data/                    Sample stock JSON, metrics catalog, schema, SQLite cache
docs/                    Requirements and metric audit notes
test/                    Unit and check scripts
images-investing/        Reference screenshots
```

## Tests

```bash
npm test
```

Additional check scripts are in `test/` (`*.mjs`) and run with `node test/<file>.mjs`.

## License

MIT
