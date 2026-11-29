# Check whether the server retries an upsert before grading its duplicate-key fallback

- Lesson: Before grading an untested duplicate-key fallback after an upsert, check whether the server retries that upsert. An equality filter on exactly a unique index's fields, not multi and outside a transaction, is retried as an update, so the fallback is unreachable by a real race.
- Why: On 8.3.7, 3,200 racing upserts gave 0 duplicate-key errors, and a control with one extra filter field gave 2,446 (#7201 adjudication, F1).
- Source: #7201 (`notes/reviews/7201-2f51f3e-adjudication.md`)
