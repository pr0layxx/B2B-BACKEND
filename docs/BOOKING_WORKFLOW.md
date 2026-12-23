# Booking workflow

Public clients request slots for a local date. The platform evaluates configured time zone, weekday windows, breaks, closed dates, capacity, slot duration, minimum lead time and maximum advance days. The application serialises capacity mutations and prevents overlapping slots from becoming overbooked after an availability configuration change. UTC timestamps are authoritative.

Create an appointment using an ISO timestamp. The transaction reserves capacity, stores the booking, upserts CRM and queues confirmation, team and configured reminder emails. A hashed booking management token permits guest cancellation or rescheduling before the configured deadline. Rescheduling releases the previous slot and acquires the target in the same transaction. Staff may cancel, complete or mark a past appointment no-show. Delayed reminders check current booking status and timestamp. Notifications retry independently of booked capacity.

