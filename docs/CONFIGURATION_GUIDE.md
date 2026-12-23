# Configuration
See .env.example for infrastructure keys. Production refuses development payments, missing SMTP, or non-HTTPS PUBLIC_URL. JWT secrets must differ and contain at least 32 characters. Set storage to an absolute persistent path outside releases. ALLOWED_ORIGINS is a comma-separated exact origin list. Settings are accessed through GET/PUT /admin/settings and validated as a complete object; use GET before editing and PUT the edited object. Cache expiry is 15 seconds. Settings changes append audit records.

Generate TOTP_ENCRYPTION_KEY as 32 random bytes encoded in 64 hexadecimal characters, and preserve it securely for account recovery. Generate the two independent JWT secrets separately.

## New infrastructure settings

- FFMPEG_PATH points to the installed FFmpeg executable. Staff video uploads are processed to MP4. The reverse proxy permits the configured upload size.
- NGINX_ACCEL defaults to false. Enable only after Nginx's internal alias and filesystem group permissions are configured and verified.
- Production startup requires HTTPS public URLs and origins, a live Razorpay key, SMTP and non-example JWT secrets. Business preflight requires the registered seller details and a writable persistent storage directory.

## Non-production provider verification

Keep a dedicated test configuration outside version control, using a Razorpay test key, test secret, webhook secret and SMTP test service. Set DOTENV_CONFIG_PATH to its path and run npm run verify:integrations. The script authenticates read-only to Razorpay test mode, verifies SMTP connectivity and, only if SMTP_TEST_RECIPIENT is explicitly provided, sends a configured test message. Do not use real live keys in the test runner. Live webhook signing and full payment/refund and delivery validation must be performed against the intended production deployment.

## Business setting additions

Use GET /admin/settings then PUT the edited complete object. New settings include guest carts, registration, payment methods, prioritised shipping rules, time windows/breaks/capacity, cancellation deadlines and reminders, organisation logo/favicon and public content visibility. Logo and favicon must reference published images. Old database settings are parsed with defaults for newly added keys. Payment advance percentage is copied to the order at checkout.

