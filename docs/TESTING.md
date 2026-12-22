# Testing
Run npm run check, npm run lint, npm test, npm run test:coverage, npm run build. Run migrations only against a dedicated schema for test, never against production during automated tests. Use RUN_DB_TESTS=1 and a database URL ending in cozzon_test for integration tests. See implementation status for actual results.

## Verified local results

- TypeScript type check, ESLint and production compilation succeeded.
- Prisma client generation, schema validation and initial migration succeeded against MySQL 8.4.
- Vitest: two suites, six passing tests, including a compound integration workflow. Coverage: 66.44% lines/statements, 71.85% branches, 76.56% functions.
- Unit coverage includes slab boundaries, invalid slab ranges, MOQ/increments, integer rounding and GST split.
- Integration coverage includes registration, login, admin permission denial, concurrent checkout and booking capacity, order idempotency, development capture replay, invoice generation and private download authorization, partial refund replay, refresh token reuse, booking rescheduling and cancellation, and Swagger document generation.
- Production npm dependency audit: zero reported vulnerabilities after dependency upgrades and patched transitive overrides.
- Real Razorpay credential verification, SMTP delivery, complete load/security/end-to-end matrix and production deployment remain unverified.

