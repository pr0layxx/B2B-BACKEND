# Performance evidence

## Local mixed catalogue benchmark

Test environment: Windows desktop, Node 24, MySQL 8.4 in Docker, 1,000 benchmark products and 4,000 variants plus the integration fixtures. Five endpoint patterns (first and later pages, attribute/availability filtering, search/price sorting, individual product detail), 20 concurrent clients, 15 seconds and an elevated rate limit in the isolated benchmark process.

| Metric | Observed |
|---|---:|
| Successful requests | 8,484 |
| Failed requests | 0 |
| Successful requests/sec | 564.18 |
| Overall p50 | 29.64 ms |
| Overall p95 | 72.00 ms |
| Overall p99 | 79.88 ms |
| Filtered attribute/availability p95 | 79.68 ms |
| Search/price sort p95 | 51.26 ms |
| Product detail p95 | 20.93 ms |

Repeat with BENCHMARK_PRODUCTS=1000 npm run benchmark:seed against the dedicated cozzon_test schema. Start the test app with BENCHMARK_MIX=1 on the load process and a suitably raised test-only rate limit. Set BASE_URL, DURATION_SECONDS and CONCURRENCY, then npm run benchmark. Record successful and failed responses, p50/p95/p99 and dataset size. The initial three-product smoke benchmark in 0.1.0 recorded p95 9.01 ms. Production p95 on the target 2-vCPU/4-GB VPS still needs verification under representative concurrency and database load.

