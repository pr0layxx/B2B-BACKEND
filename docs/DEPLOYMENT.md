# Ubuntu VPS deployment

This is the single-VPS production target. Use a dedicated non-root service user and Ubuntu LTS. The supplied CI and deployment configuration has been exercised locally through the build, migration, storage, FFmpeg and database preflight; the remote VPS and its DNS/SSL configuration require final verification.

## Provision and configure

Install supported Node.js LTS (the project uses Node 24 for CI), the official MySQL 8.4 LTS APT repository packages, Git, Nginx, FFmpeg, Certbot and PM2. Keep system packages patched. Bind MySQL to loopback and use separate accounts for normal application data access and schema migrations. Restrict SSH to authorised keys and enable a firewall permitting only SSH/HTTP/HTTPS. MySQL port 3306 must remain private.

Example service directories, owned by the non-root cozzon user:

```bash
sudo install -d -m 0750 -o cozzon -g cozzon /opt/cozzon/releases /opt/cozzon/shared /opt/cozzon/backups
sudo install -d -m 0700 -o cozzon -g cozzon /opt/cozzon/shared/storage
```

Set the runtime `.env` under /opt/cozzon/shared with mode 600. Use STORAGE_PATH=/opt/cozzon/shared/storage, PORT=3000 and NODE_ENV=production. Configure distinct generated JWT and encryption keys, exact HTTPS customer/admin origins, a live Razorpay account and webhook secret, SMTP with TLS, and the HTTPS API domain. See .env.example.

First deployment: clone/build a release as the cozzon user, link the protected .env, run npm ci, npm run db:generate, npm run build and npm run db:migrate with the designated migration account. Bootstrap the Super Admin once using protected ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_TOTP_SECRET. Provide a private JSON file with initial business settings (registered seller name/address, GSTIN, state, currency, contacts and tax/shipping policy), set BUSINESS_SETTINGS_FILE to its path and use npm run business:bootstrap. Remove bootstrap secrets from runtime configuration. Ordinary updates use admin APIs.

```bash
npm run preflight
pm2 startOrReload deployment/ecosystem.cjs --update-env
pm2 save
pm2 startup
```

The deployment PM2 configuration expects /opt/cozzon/current to be a symlink to the release. Configure Nginx with deployment/nginx.conf, replace the domain, run nginx -t and reload. Obtain the TLS certificate through certbot --nginx and enable automatic renewal. Verify /health/live and /health/ready externally, then check the authenticated /api/v1/admin/system worker heartbeat and disk space. Configure the Razorpay captured and refund event webhooks. Validate frontend CORS and login.

## Internal media acceleration

Default NGINX_ACCEL=false streams files through Fastify. For NGINX_ACCEL=true the authorised API returns an internal Nginx redirect to the persistent storage alias. Configure a dedicated cozzon-media group, add cozzon and www-data, expose only the required ancestor directories for traversal, and use group-readable mode 0640 files and SGID 2750 media directories. Existing stored files need an intentional permission migration restricted to the persistent media path. Restart Nginx after group changes. The internal location must never be publicly accessible. Keep .env, backup archives and temporary mail outside Nginx aliases. Verify positive and denied download cases from both frontends.

## GitHub Actions and rollback

CI verifies MySQL migrations, FFmpeg, lint, types, tests, coverage, build and dependency audit. The protected workflow dispatch in .github/workflows/deploy.yml uses SSH_PRIVATE_KEY, SSH_KNOWN_HOSTS, VPS_HOST and VPS_USER. Restrict the environment to the main branch and require successful CI. scripts/deploy.sh creates a separate release, builds and applies forward-safe migrations, executes preflight, switches the symlink, restarts PM2 and checks health. It restores the previous application symlink if the post-deployment check fails. Confirm the previous release remains schema-compatible before rollback; use a tested forward fix or restore for incompatible schema changes.

## Operations

Schedule scripts/backup.sh via cron or a systemd timer under the service account. Use a separate protected backup directory and MYSQL_CNF with a restricted backup user. Rotate and retain PM2/Nginx logs, monitor authenticated system health and keep offsite encrypted copies. Rehearse recovery to a fresh schema and storage directory. See BACKUP_AND_RESTORE.md.

