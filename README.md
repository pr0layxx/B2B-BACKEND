# CozzoN B2B backend

Fastify / strict TypeScript service with MySQL 8.4, Prisma, separate customer and staff API permissions, and a persistent MySQL worker.

**Release status:** 0.2.0 release candidate, verified locally. Read [implementation status](docs/IMPLEMENTATION_STATUS.md) for remaining live release gates.

## Start locally

1. Install Node.js 24 LTS, MySQL 8.4 and FFmpeg (for staff video processing). The optional compose file starts MySQL only.
2. Run `npm ci` and copy `.env.example` to `.env`. Set database URL, two independent high-entropy JWT secrets, a 64-character hexadecimal random TOTP_ENCRYPTION_KEY, SMTP sender, and administrator credentials. Never use example secrets in production.
3. Run `npm run db:generate`, then `npm run db:migrate`.
4. Choose a unique administrator email and a strong password. Generate a random Base32 TOTP secret in an authenticator setup flow and set `ADMIN_TOTP_SECRET`. Add the same secret to the authenticator (SHA-1, six digits, 30 seconds), then run `npm run db:seed` once. Delete bootstrap variables from the runtime environment.
5. Start `npm run dev`. In a second terminal run `npm run build` then `npm run worker`.
6. Open http://localhost:3000/docs for Swagger. Read [API reference](docs/API_REFERENCE.md) for payloads and permissions.

Development mail is saved privately in `storage/dev-mail`. Use valid SMTP in production. Development payments run only outside production.

## Verification

`npm run check`, `npm run lint`, `npm test`, `npm run build`, `npm run test:coverage`, `npm run preflight`. MySQL integration tests require the dedicated test schema. See [testing](docs/TESTING.md). Use a dedicated non-production environment for provider credential checks.

## Deployment

See [deployment](docs/DEPLOYMENT.md), [security](docs/SECURITY.md), [configuration](docs/CONFIGURATION_GUIDE.md) and [backup and restore](docs/BACKUP_AND_RESTORE.md).

```text
src/core           configuration, HTTP policy, database, settings, queue
src/modules        authentication, catalogue, pricing, commerce, payments,
                   customisation, sales, administration, media
src/app.ts         route registration
src/server.ts      HTTP process
src/worker.ts      background process
prisma/            schema, migration, administrator seed
tests/             automated tests
deployment/        PM2, Nginx, optional local MySQL
scripts/           operations
docs/              system and integration documentation
```

