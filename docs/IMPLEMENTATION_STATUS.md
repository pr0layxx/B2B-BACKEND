# CozzoN backend 0.2.0 — implementation status

The second development iteration completes the principal missing commerce workflows from 0.1.0. The release candidate has been exercised on a dedicated MySQL 8.4 test database. Live production approval depends on the external verification and accounting review below.

## Remaining-requirements disposition

| Requirement from 0.1.0 | Current implementation |
|---|---|
| Advanced catalogue | Search name/SKU/description, category/product and variant attribute filters, availability, price, featured, sorting, pagination, CSV export/import and dated promotions |
| Guest cart | Expiring hashed capability, server-side storage, ownership-safe merge with authenticated cart and limits |
| Pricing | Exact minor units, slab and customer precedence, dated promotional prices, accepted quotation line and negotiated customisation prices |
| Shipping | Prioritised state/PIN rules, flat, per-kg, per-piece, pickup, blocked destination and free thresholds; GST on shipping |
| Cancellation | Idempotent per-line cancellation with cumulative rounding; reservation release/restock/scrap, production disposition, outstanding refund review |
| Payment recovery | Persistent callback inbox with retry, receipt-based Razorpay order recovery, captured payment polling, refund polling, recorded manual bank transfers/refunds, reconciliation actions |
| Documents | FY-scoped consecutive numbering; advance payment receipts, final tax invoices after production, credit/debit notes with original invoice reference and immutable snapshots; private PDFs |
| Artwork | Customer art, staff proof, customer approval/rejection, revision history and production gate |
| Booking | Configurable weekday windows, breaks, closures, capacities, lead times, cancellation window and reminders; overlap locking; admin cancellation/completion/no-show |
| CRM | Enquiries, manual leads, activities, tags, value, lost reason, assignment, follow-up job, conversion |
| Quote | Revisioned negotiated offers, PDF delivery, customer response, expiry validation, idempotent order conversion |
| Feedback | Completed-order customer submission, staff moderation, published feedback and no original text edits |
| Reports | Daily sales, product categories, variants, repeat customers, lead stages, production, low stock and paginated order CSV |
| Delivery and media | Delivery attempts, SMTP retry tracking, private images, staff MP4/WebM processing with FFmpeg, private downloads, referenced-file checks, tombstone cleanup, orphan cleanup |
| Admin and audit | Additional product/attribute/category/price/stock/customer/order/booking/CRM/document/notification/system operations; transaction audits for sensitive changes and request-level audit fallback |
| OpenAPI | Core request bodies, parameters, query and security documentation; model-based response schemas and binary/CSV metadata |
| Verification | Migration, regression, end-to-end, concurrency, signed webhook recovery, checksum restore, dependency audit and larger-catalogue local benchmark |

## Release gates

- Real Razorpay test-mode credentials and an approved SMTP test inbox. Signed mocked-provider tests exercise the integration logic without live charges. The SMTP development adapter writes test messages to private local storage. Run the real credential check using a dedicated test configuration. See CONFIGURATION_GUIDE.md.
- Ubuntu VPS deployment, TLS, Nginx internal media permissions, worker, SMTP, live webhook endpoint, and representative VPS performance require access to the intended host.
- Confirm GST treatment, HSN/SAC for every supplied service, invoice/credit-note policy, reverse-charge treatment, statutory digital-signature and e-invoicing/IRN applicability with CozzoN's accounting professional. Existing issued invoice identifiers are preserved; old quotation offers without line data must be reissued for conversion.
- Operational sign-off should include independent security assessment, a full permission and failure-injection matrix, production restore drill and recovery time assessment. Current tests cover key flows, with incomplete branch coverage. OpenAPI uses model-based and explicit composite response schemas; dynamic JSON and selected nested projections retain flexible schemas. Bulk CSV import uses JSON columns for structured values. Staff can manually configure flat delivery for bespoke shipments; there is no live logistics-provider integration. Admin operation fallback audits record actor and outcome after successful requests; transaction-level before/after detail exists for sensitive workflows and selected others.
- Credit/debit notes record approved financial document corrections. A finance operator must record the corresponding refund/balance/cancellation workflow separately where applicable. The application does not submit GST returns or obtain IRNs automatically. Late, duplicate or excess captures unresolved by automatic lookup remain visible for human reconciliation.

See TESTING.md, PERFORMANCE.md, SECURITY.md and DEPLOYMENT.md for evidence and go-live steps. The application has no mandatory Redis or paid infrastructure subscription.

