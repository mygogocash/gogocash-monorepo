# Widen lost-update race windows to `AT_ONCE_MS` and fake `Date` for database-clock leases

- Lesson: Bound lost-update contract race windows with `AT_ONCE_MS` instead of short fixed delays like 100 ms, and fake `Date` directly when testing database-clock leases.
- Why: A fixed 100 ms window let a read-outside-session mutant held back 150 ms pass (#6581). The lease contract could not catch an application-clock adapter until `Date` itself was faked and the expiry was read after each take (#6582). The expiry is meant to move on the database clock (`$$NOW`).
- Source: #6581, #6582, #6583 (#6557)
