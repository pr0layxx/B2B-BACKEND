# Orders and cancellation

Customer checkout and administrator manual order creation share pricing, inventory reservations and idempotency. Acceptance of a quotation uses the same checkout transaction and links one accepted quotation to one order.

```mermaid
stateDiagram-v2
 [*] --> PENDING_PAYMENT
 PENDING_PAYMENT --> CONFIRMED: advance threshold
 PENDING_PAYMENT --> CANCELLED: unpaid expiry
 PENDING_PAYMENT --> RECONCILIATION: late or partial expiry
 CANCELLED --> RECONCILIATION: late capture
 CONFIRMED --> RECONCILIATION: excess capture
 RECONCILIATION --> CONFIRMED: finance resolution and stock
 RECONCILIATION --> CANCELLED: fully refunded and closed
 CONFIRMED --> CANCELLED: full cancellation
 CONFIRMED --> COMPLETED: delivered
```

Partial cancellations are idempotent, limited to unshipped quantities, and store reason, exact component differences and inventory movements. Customised lines cancel in full. During production, a staff member must select RESTOCK or SCRAP for consumed ready-stock material. Amounts due are calculated using immutable order total less cancellation amount and net payments. Refunds are separately recorded through the payment workflow. Partial shipments update dispatched quantities under an order lock and require an issued tax invoice, confirmed payment, production completion and reconciled balance. Delivery updates all completed shipments and closes an entirely dispatched order. A return-to-origin status is recorded for staff review.

