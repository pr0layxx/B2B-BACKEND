# REST API reference

Base path /api/v1. Success response is {success:true,message,data}; some list routes include meta. Error responses include success:false, error.code, error.message, optional validation issues, and requestId. JSON requests use Content-Type: application/json. Protected requests require Authorization: Bearer <access-token>. Admin permissions are checked server-side. All monetary amounts are integer paise and timestamps use UTC ISO 8601. IDs are UUIDs. Page parameters page (default 1) and limit (default 20, maximum 100) apply where supported.

Fastify Swagger route discovery is at /docs and /docs/json in development. Zod validators are implemented in src/modules. The generated OpenAPI includes core workflow body schemas, parameters, bearer requirements and response envelopes; remaining route payloads and detailed response data schemas need enrichment before release.

## Authentication
| Method | Path | Payload / scope |
|---|---|---|
| POST | /auth/register | name, email, password, business, optional phone, gstin |
| POST | /auth/login | email, password, administrator totp |
| POST | /auth/verify-email | token |
| POST | /auth/forgot-password | email |
| POST | /auth/reset-password | token, password |
| POST | /auth/refresh | refreshToken |
| POST | /auth/change-password | current, password (authenticated) |
| POST | /auth/logout | authenticated |
| POST | /auth/logout-all | authenticated |
| GET | /auth/sessions | authenticated |
| DELETE | /auth/sessions/:id | authenticated |

## Customer and public APIs
| Method | Path | Scope / parameters |
|---|---|---|
| GET | /products | public; page, limit, q, categoryId, sort |
| GET | /products/:slug | public |
| GET | /products/:id/matrix | public |
| POST | /products/:id/price | authenticated; items, stateCode |
| GET | /categories | public |
| GET | /settings/public | public |
| GET | /businesses/me | owner |
| PUT | /businesses/me | name, phone, gstin, type, website |
| GET/POST | /businesses/addresses | owner; address schema below |
| PUT/DELETE | /businesses/addresses/:id | owner |
| GET/PUT/DELETE | /cart | owner; PUT array of variantId, quantity |
| DELETE | /cart/:id | owner; variant ID |
| POST | /checkout/price | items, stateCode, optional customisations |
| POST | /checkout | items, billingId, shippingId, expectedTotal, optional notes and customisations; Idempotency-Key |
| GET | /orders | owner |
| GET | /orders/:id | owner |
| POST | /payments/orders | orderId, advance |
| POST | /payments/verify | providerOrder, providerPayment, signature |
| POST | /payments/webhook | signed Razorpay event, raw JSON |
| POST | /payments/development/capture | development only; paymentId |
| GET | /invoices/:id/download | owner or invoices.view |
| GET | /customisations | public |
| POST | /customisations/:id/artwork | owner; mediaId |
| GET | /orders/:id/production | owner |
| GET | /bookings/slots | public; date YYYY-MM-DD |
| POST | /bookings | start, email, name, business, phone, reason, optional quantity |
| POST | /bookings/:id/cancel | token |
| POST | /bookings/:id/reschedule | token, start |
| GET/POST | /quotations | customer; POST requirements, quantity |
| POST | /quotations/:id/respond | revision, accept |
| GET | /content/:kind | public CMS, TESTIMONIAL, PORTFOLIO |
| GET | /content/:kind/:slug | public |
| POST | /media | authenticated multipart image |
| GET | /media/:id | owner or authorised staff |

Address schema: name, line1, optional line2, city, two-digit GST stateCode, six-digit postalCode, country IN.

Bulk pricing:
```json
{"items":[{"variantId":"<UUID>","quantity":10}],"stateCode":"19","customisations":[]}
```
Checkout requires the same items plus billingId, shippingId and expectedTotal. Attach optional customisation objects with serviceId, variantId, quantity, instructions.

## Admin
| Method | Path | Permission |
|---|---|---|
| GET/POST | /admin/products | products.update / products.create |
| PUT | /admin/products/:id | products.update |
| POST | /admin/categories | products.update |
| GET/POST | /admin/attributes | products.update |
| POST | /admin/products/:id/variants | products.update |
| PUT | /admin/variants/:id | products.update |
| PUT | /admin/products/:id/customer-prices | products.update |
| POST | /admin/inventory/:id/adjust | inventory.adjust |
| GET | /admin/inventory/:id/movements | inventory.adjust |
| GET | /admin/customers | customers.view |
| POST | /admin/customers | customers.manage |
| POST | /admin/customers/:id/addresses | customers.manage |
| PATCH | /admin/customers/:id | customers.manage |
| GET/POST | /admin/orders | orders.view / orders.create |
| POST | /admin/orders/:id/cancel | orders.cancel |
| POST | /admin/orders/:id/shipments | orders.fulfil |
| PATCH | /admin/shipments/:id | orders.fulfil |
| GET | /admin/payments | payments.record |
| POST | /admin/payments/manual | payments.record |
| POST | /admin/payments/:id/refunds | payments.refund |
| POST/PUT | /admin/customisations | customisations.manage (PUT includes :id) |
| POST | /admin/artwork/:id/review | customisations.manage |
| POST | /admin/orders/:id/production | production.manage |
| GET | /admin/bookings | bookings.manage |
| GET | /admin/leads | crm.manage |
| PATCH | /admin/leads/:id | crm.manage |
| GET | /admin/quotations | quotations.manage |
| PUT | /admin/quotations/:id | quotations.manage |
| GET/POST | /admin/content | content.manage |
| PUT | /admin/content/:id | content.manage |
| GET/PUT | /admin/settings | settings.update |
| GET | /admin/audit | audit.view |
| GET | /admin/jobs | jobs.manage |
| POST | /admin/jobs/:id/retry | jobs.manage |
| GET | /admin/dashboard | reports.view |
| GET | /admin/system | system.view |
| GET | /admin/media | media.manage |
| PATCH | /admin/media/:id | media.manage |
| GET/POST | /admin/roles | Super Admin |
| PUT | /admin/roles/:id | Super Admin |
| GET/POST | /admin/staff | Super Admin |
| PATCH | /admin/staff/:id | Super Admin |

Product payload contains slug, sku, name, description, categoryId, attributes object, media ID array, status, featured, moq, maxQty, increment, aggregation, madeToOrder, leadDays, hsn, taxBps, taxInclusive and slabs (minimum, maximum or null, unitPrice). Variant payload contains sku, attributes, colour, adjustment, moq, active, weightGrams, lowThreshold. Inventory adjustment takes delta and reason. Manual payment takes orderId, amount, reference, reason. Refund takes amount, reason and Idempotency-Key. Shipment takes courier, awb and items [{itemId,quantity}]. See individual implementation files for strict validation, optional defaults and enum values.

