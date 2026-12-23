# Pricing engine

All calculations use integer minor units and integer half-up proportional rounding. Across the selected variants, quantities are grouped by product, colour or variant according to product configuration. Validate product and variant MOQ, increment, maximum and available stock. Slabs are contiguous, start at MOQ and end without an upper bound.

Line price precedence is accepted quotation variant unit price, customer-specific product unit price plus variant adjustment, active promotion (lowest eligible price below the qualifying slab) plus variant adjustment, then the volume slab plus variant adjustment. Promotional time windows use server time and prices are snapshotted at checkout. Quotation customisation overrides apply only to the same service, variant and quantity stated in the accepted offer. The service validates eligibility and artwork requirements.

Shipping rules match priority, destination state, PIN prefix and delivery/pickup method. Rules may charge a flat base, a per-kg or per-piece amount, allow pickup or block service. A rule may grant a free-shipping threshold and has its own tax basis points. The previous default flat charge remains the fallback. A postcode-specific quote should include postalCode on preview. Checkout independently uses the owned address.

Taxes are computed per line, split between CGST/SGST or IGST according to configured seller and shipping state. The invoice stores exact snapshots. Cancellation reduces each component by the difference between previous and remaining proportional values, preserving rounding across repeated cancellations.

