# Seed recorded TTL dates outside the host clock window

- Lesson: A Mongo TTL index uses the host clock, not Jest's frozen clock. Seed a row that must survive the suite with a finished_at outside the expire window, and do not move the suite clock to prove the index.
- Why: Step 11 stored finished_at at the frozen step base. On a host whose clock is past that date plus 30 days, mongod can delete the row during replay and the recording no longer matches.
- Source: #6915, 26 Nov 2026
