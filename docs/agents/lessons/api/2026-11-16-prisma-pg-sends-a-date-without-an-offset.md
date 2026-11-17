# A Date bound through @prisma/adapter-pg carries no offset

- Lesson: `@prisma/adapter-pg` 7.10.1 sends a bound JS `Date` as `YYYY-MM-DD HH:MM:SS.mmm`, the UTC wall time with no offset, so a `timestamptz` column reads it in the session's TimeZone: under `Asia/Bangkok` the stored instant is 7 hours early. On read, a `timestamptz` comes back as session wall time read as UTC. So bind `date.toISOString()` with a `::timestamptz` cast, and read with `col AT TIME ZONE 'UTC'`.
- Why: Reading the driver source suggested the write direction was safe. Only a test that writes through the adapter and reads the epoch milliseconds through a separate `pg` connection, under three session zones (`PGOPTIONS=-c TimeZone=...` on the pool, no `SET`), showed it was not. The test server inherits the host zone, so a UTC-only run hides both directions.
- Source: #6602 Part 3
