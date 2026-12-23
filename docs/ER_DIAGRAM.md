# Entity relationships
```mermaid
erDiagram
 User ||--o{ Session : has
 User ||--o{ UserRole : has
 Role ||--o{ UserRole : contains
 Role ||--o{ RolePermission : grants
 Permission ||--o{ RolePermission : assigned
 User ||--o| Business : owns
 User ||--o{ Address : owns
 Category ||--o{ Product : groups
 Product ||--o{ Variant : defines
 Product ||--o{ PriceSlab : prices
 User ||--o{ CartItem : selects
 Variant ||--o{ CartItem : selected
 User ||--o{ Order : places
 Order ||--o{ OrderItem : contains
 Variant ||--o{ OrderItem : snapshots
 OrderItem ||--o{ Reservation : holds
 Variant ||--o{ Movement : records
 Order ||--o{ Payment : receives
 Payment ||--o{ Refund : records
 Order ||--o{ Invoice : documents
 Order ||--o{ Shipment : dispatches
 Order ||--o{ OrderCustomisation : contains
 Customisation ||--o{ OrderCustomisation : configures
 OrderCustomisation ||--o{ ArtworkRevision : revises
 Order ||--o| ProductionJob : schedules
 ProductionJob ||--o{ ProductionHistory : tracks
 BookingSlot ||--o{ Booking : contains
 Quotation ||--o{ QuotationRevision : revises
 User ||--o{ Media : uploads
 Product ||--o{ Promotion : prices
 Order ||--o{ Cancellation : adjusts
 Order ||--o{ Feedback : receives
 Order ||--o| Quotation : converted
 Lead ||--o{ LeadActivity : tracks
```
Setting, GuestCart, InvoiceSequence, BookingLock, Content, Attribute, Audit, Webhook, DeliveryLog, Job and Idempotency have independent operational keys. See the Prisma schema for fields, indexes and deletion behavior.

