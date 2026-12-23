# Security verification

Controls include Argon2id, HS256 short-lived access and rotating refresh JWTs with distinct secrets, database sessions/revocation, encrypted TOTP with replay prevention, account lockout, role permissions, record ownership, Zod, CORS allowlist, secure headers, bounded rate limits, upload type/signature limits and image/video re-encoding, safe storage paths, private media downloads, parameterised SQL, signed durable webhook inbox, idempotent mutations and structured redacted logs.

The API uses bearer headers and a separate guest-cart capability. Avoid browser persistent storage for refresh credentials where possible; protect frontend sessions against XSS. Production requires HTTPS origins, a live Razorpay key, SMTP and non-example secrets. SMTP requires TLS. Public/private media acceleration is optional; keep the internal alias protected.

Local tests cover permission denial, document ownership denial, TOTP and refresh replay, invalid images, signed webhook tamper and duplicate delivery, concurrent inventory and booking capacity, queue reclaims and cancellation/refund idempotency. Production and development dependency audit reports should be rerun before each release. No vulnerability-free guarantee is implied by the audit. Independent security review and the remaining failure-injection and permission matrix are production gates.

