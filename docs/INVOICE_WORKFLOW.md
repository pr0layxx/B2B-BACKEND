# Invoice workflow
The worker uses an order/type unique constraint and UUID-derived invoice number. It creates a PDF in persistent private storage and enqueues delivery. Ready-stock full payments create TAX_INVOICE. Made-to-order full payments create PAYMENT_RECEIPT. The initial PDF layout and timing policy require accountant review before issuing real tax invoices. Corrections, credit notes, debit notes and final production tax invoice timing remain outstanding. Authenticated download verifies the order owner or invoice permission.

