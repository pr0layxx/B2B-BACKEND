# Database design

The canonical schema is `prisma/schema.prisma`. The generated initial migration is in `prisma/migrations`. All identifiers are UUIDs except natural uniqueness keys (emails, SKUs, slugs, slots and idempotency scopes). Monetary columns are signed INTEGER minor units with service-level positive/range checks. Reservation and booking counters use atomic conditional mutations. Foreign keys preserve historical references. Avoid deleting financial history. Product attribute and snapshot data are JSON because the garment vocabulary and historical tax/pricing details evolve independently of the relational entities.

