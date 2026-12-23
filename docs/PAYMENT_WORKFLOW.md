# Payments and reconciliation

Create checkout then a payment order. The provider adapter uses a stable internal receipt for Razorpay order creation. The checkout callback is verified with HMAC and independently fetched provider details. Signed webhook raw bytes are validated before an inbox event is persisted. Event processing locks the inbox and order, records the capture once and updates reservations/payment state. Failed signed events remain recorded and can be replayed by the worker.

If provider creation times out, the payment remains uncertain and blocks duplicate initiation. The worker queries by receipt, then recovers the identified order or safely retries with the same receipt after the grace interval. It checks order payments and pending provider refunds. Manual payment recording and manual refund recording require separate staff permissions and unique bank references. Gateway refund intents use persisted idempotency keys and track provider statuses.

Orders with late or excess capture enter RECONCILIATION. Finance checks the effective outstanding balance and available inventory, can record/refund captured funds, and resumes eligible orders or closes fully refunded unfulfilled orders using the reconciliation endpoint. No fulfilment occurs until the effective balance and document requirements are satisfied. The configurable advance percentage is snapshotted on checkout.

Real account credentials, webhook delivery and actual settlement verification remain necessary before go-live. See [Razorpay webhooks](https://razorpay.com/docs/webhooks) and [order retrieval](https://razorpay.com/docs/api/orders/fetch-with-id).

