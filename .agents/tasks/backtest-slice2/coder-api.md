
## coder-api iteration 1
Implemented 8.1: lib/api.js `api.backtest({method,path,body})` (GET/POST /api/backtest/runs, GET/DELETE /:runId; 400/403/404/409/502; single in-flight flag freed in finally; optional `backtestLoadData` injection), server.js dispatches /api/backtest/* after the shared guard; lib/store.js gained `backtestsAvailable`. Lambda untouched.
Implemented 8.2: test/backtest-api-check.mjs (in-process api with throwaway tables + real server on a random 3100-3899 port for 401/signed-in paths, Lambda 404, infra guard).
Ran: backtest-api-check (all pass), handler-check, auth-check, all other test/backtest-*-check.mjs: exit 0, no FAIL.
Assumptions: POST body is the Run_Config (optional `signalOnly`); market defaults US and universe defaults to saved symbols as in the CLI; data-load failure -> 502; other methods -> 405; 400 body has `errors` list; the 409 check runs before validation.
Not committed (as instructed). Tasks 8.1, 8.2 ticked.
