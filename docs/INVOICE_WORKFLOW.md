# Invoice, receipt and correction workflow

Verified payment issues a tax invoice for fully paid ready-stock orders. A payment to an order in production generates an immutable payment receipt linked to the payment. A fully paid production order queues its final tax invoice on production completion. Dispatch is gated on payment, production and an available tax invoice PDF.

The numbering sequence is locked in MySQL and scoped by financial year in Asia/Kolkata. The prefix contributes at most three characters and the identifier is at most 16 characters. Each issuance key is unique per order and document type. PDF rendering and mail run asynchronously and retries reuse the issued record. The PDF records seller/recipient registration details where present, addresses, order, SKU, HSN/SAC, quantity, taxable values and CGST/SGST/IGST. Document downloads enforce order ownership or an appropriate administrator permission.

An authorised finance operator may issue CREDIT_NOTE or DEBIT_NOTE against an issued tax invoice through the corrections API, supplying a reason and explicit taxable value/tax components. Corrections are immutable, bounded, audit-recorded and idempotent. A financial operator records the associated payment/refund/cancellation separately. Cancellation decrements the effective order amount and preserves the initial order and issued-document history.

Applicable Indian tax-invoice and correction requirements depend on tax registration, nature of supply, invoice timing, e-invoicing applicability and regulatory changes. Validate the registered details, HSN/SAC, reverse charge, signatures, timing and whether an IRN/QR code is required with the business accountant before issuing live tax invoices. See [CBIC GST invoice rules](https://cbic-gst.gov.in/gst-invoice-rules.html) and [CBIC CGST Act](https://cbic-gst.gov.in/pdf/CGST-Act-Updated-01082021.pdf).

