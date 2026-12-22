# Configuration
See .env.example for infrastructure keys. Production refuses development payments, missing SMTP, or non-HTTPS PUBLIC_URL. JWT secrets must differ and contain at least 32 characters. Set storage to an absolute persistent path outside releases. ALLOWED_ORIGINS is a comma-separated exact origin list. Settings are accessed through GET/PUT /admin/settings and validated as a complete object; use GET before editing and PUT the edited object. Cache expiry is 15 seconds. Settings changes append audit records.

Generate TOTP_ENCRYPTION_KEY as 32 random bytes encoded in 64 hexadecimal characters, and preserve it securely for account recovery. Generate the two independent JWT secrets separately.

