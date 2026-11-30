# Yahoo-from-AWS probe (Phase 2, task 6)

**Date:** 2026-11-30. **Account:** 557690612967 (IAM user `Develop`, profile `my-aws-account`). **Region:** ap-southeast-7.

**Result: Yahoo Finance works from Lambda in ap-southeast-7. No blocking or rate limiting was seen.** All probe resources were deleted afterwards and verified gone: function, IAM role, log group. No stack was created.

## What ran

A temporary Lambda function, `stock-dashboard-yahoo-probe`, ran the app's real `lib/api.js` and `src/` metric modules with an in-memory cache, so every request went to Yahoo. Settings: nodejs22.x, arm64, 512 MB, 120 s timeout.

- **5 back-to-back invocations:** `full`, `events` and `quotes` for KBANK.BK, TSLA, AAPL, PTT.BK and ADVANC.BK, so 15 requests per invocation.
- **3 invocations of `sector`:** KBANK.BK, TSLA and PTT.BK, 12 peers each.

## Results

| Check | Result |
|---|---|
| Stock requests | **75/75 returned 200**, with no warnings and no Yahoo errors |
| `full` | 200–1,223 ms (the first call includes getting the Yahoo cookie and crumb) |
| `events` | 42–1,192 ms |
| `quotes` | 31–84 ms |
| One invocation (15 requests) | 3.1–5.7 s |
| `sector` (12 peers) | 1.2–2.4 s after the fix below, well under the 29 s API Gateway limit, so the background `SectorWorker` is **not needed** |
| PC baseline (same code) | 16/16 returned 200, 6.4 s total; AWS was as fast or faster |
| Lambda arm64 in ap-southeast-7 | **available** (template keeps `Architecture=arm64`) |
| Region opt-in | ap-southeast-7 `ENABLED` |

## Problems found and fixed

1. **`sector` failed on Lambda with `Unexpected token 'export'`.** Node 26 on the PC detects ES-module syntax in `src/*.js` automatically. Lambda's Node 22.23 treated those files as CommonJS. **Fix:** added `src/package.json` with `{ "type": "module" }`. Retested on Lambda: 3/3 `sector` calls returned 200. All local suites pass, including `browser-check`.
2. **Account limit: Lambda memory is capped at 512 MB.** Creating the function with 1,024 MB failed with `MemorySize ... must have value less than or equal to 512`. **Fix:** `template.yaml` now uses `MemorySize: 512`. To use more, request a Service Quotas increase.
3. **Account limit: 10 concurrent Lambda executions** (the new-account default). That is enough for one user. If several users load the sector tab at once, requests above 10 are throttled, so a quota increase should be requested before inviting many users.

## Not covered by this probe

- Behaviour under sustained traffic over days (Yahoo could still rate-limit later). The app's DynamoDB cache keeps request volume low.
- API Gateway, CloudFront and DynamoDB in AWS. Those are checked in the first `prod` deploy (task 7).
