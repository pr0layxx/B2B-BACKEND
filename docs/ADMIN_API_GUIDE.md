# Admin API guide
Login with email, password and TOTP. Pass access token in the bearer header. Use /api/v1/admin for catalogue, inventory, order creation/cancellation/shipments, customers, business verification, booking and CRM lists, quotations, content, settings, audit, job retry, dashboard and system monitoring. Paginated lists default to 20, max 100. See API reference for route permission matrix and schemas in source. Never render private file paths or internal notes to the customer application.

