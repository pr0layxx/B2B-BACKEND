# Order workflow
```mermaid
stateDiagram-v2
 [*] --> PENDING_PAYMENT
 PENDING_PAYMENT --> CONFIRMED: verified threshold
 PENDING_PAYMENT --> CANCELLED: expiry or unpaid cancellation
 CANCELLED --> RECONCILIATION: late capture
 PENDING_PAYMENT --> RECONCILIATION: late capture
```
Manual registered-customer orders share checkout and inventory services. Idempotency keys are scoped to the customer and compare request fingerprints. Reusing a key with a different request returns conflict. Partial shipments update dispatched line quantities under order lock and only run when paid and production is complete.

