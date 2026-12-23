# CRM and quotation workflow

Registration, booking and enquiries create or associate leads by canonical email. Staff may create leads, set sales stage/value/tags/lost reason, assign eligible salespeople, record communication activities and follow-up dates. A worker queues due follow-up emails to assigned staff or configured sales recipients. Conversion creates or links a customer account without exposing credentials.

Customers request quotations. Sales staff issue structured revisions with variant quantities and negotiated prices, optional custom selections and negotiated custom charges, terms and expiry. The revision document is generated as PDF and queued for email. The customer can accept/reject the current unexpired revision. Accepted offers have authenticated preview and convert APIs; conversion uses the same stock, address, tax and order creation transaction. Only one order can consume an accepted quotation and the same idempotency key returns the same order. Legacy offers without structured lines can be reissued before conversion.

