# Check that an already-hidden or empty step filter does not exclude its own seeded row

- Lesson: For a step named as an "already hidden" or "empty" case, verify the step's own query filter does not exclude the seeded row before concluding the guard matched it.
- Why: In #6895, step 11 seeded `offer_id` 2002 and excluded 2002 in its own `$nin`, so its stamp write matched 0 rows vacuously.
- Source: #6895 (6895-796270f.md), 23 Nov 2026
