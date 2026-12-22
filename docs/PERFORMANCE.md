# Performance
A repeatable catalogue workload is available: BASE_URL=http://127.0.0.1:3000 DURATION_SECONDS=30 CONCURRENCY=20 node scripts/load.mjs. Populate a representative catalogue, warm the cache, then repeat with 10, 20 and 50 concurrency. Record p50/p95, RPS, failures, machine specs and data size. No production p95 claim is made without a representative VPS benchmark.

Local smoke benchmark recorded on Windows with MySQL 8.4 in Docker, three fixture products, five concurrent clients, ten seconds and temporarily elevated process-local rate limit. 7,491 requests, 0 failures, 748.5 requests/s, p50 6.28 ms, p95 9.01 ms. The earlier default-limit run returned 6,520 throttled requests out of 6,639 attempts. Results are specific to this small local fixture and do not establish the VPS production latency target.

