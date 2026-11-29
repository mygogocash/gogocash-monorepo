# Reset a positive ledger readiness cache with a missing index

- Lesson: In a recorded GoGoPass webhook suite, make the ledger collection visible with one required index missing. Call `recordWebhookEvent` with a valid synthetic event and a time beyond the five-minute readiness cache, then restore the index before recording the request.
- Why: An absent collection returns `missing` and leaves the previous positive timestamp in place. A visible collection with an incomplete index list resets the timestamp and returns `not_ready` before writing a row. The recorded request then sends the same index read when run alone or after another ledger write.
- Source: #6404 Part 5
