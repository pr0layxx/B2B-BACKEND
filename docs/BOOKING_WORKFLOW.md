# Booking
Use /bookings/slots?date=YYYY-MM-DD in the configured business timezone. Send ISO date-time with offset (or Z) to /bookings. Server validates lead time, working days/hours, closed dates and slot length. Slot capacity is reserved atomically. The appointment and CRM lead upsert commit together with notification jobs. Booking response returns a private cancellation token. Email failure is retried by the worker independently. Cancellation requires the token and an upcoming confirmed booking.

