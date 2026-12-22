# Architecture

A modular monolith keeps stock, orders, payments, jobs and booking capacity in a single transactional database. HTTP handlers validate input through Zod and call reusable services. Prisma is the normal database access boundary. Parameterized raw queries implement conditional stock mutations, order locking and queue claims.

```mermaid
flowchart LR
 Customer --> Nginx --> API[Fastify API]
 Admin --> Nginx
 API --> MySQL
 API --> Razorpay
 API --> Files[Private storage]
 Worker --> MySQL
 Worker --> Files
 Worker --> SMTP
 Razorpay --> Nginx
```

One API and one worker process are sufficient for an initial VPS. A worker claims jobs using row locks with expiry. The API never waits for PDF generation or SMTP. Configuration is environmental for infrastructure and a typed database record for business settings. UTC database timestamps and exact integer minor units are used across modules.

