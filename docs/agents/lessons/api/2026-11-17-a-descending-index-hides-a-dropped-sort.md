# A descending index hides a dropped sort

- Lesson: When a collection already has an index that walks the same keys newest-first, `findOne` can return the newest row after `.sort()` is removed. Kill that mutant with the recorded command, which still names the sort, not with the row the query happens to return.
- Why: On the partner-order-notice port (#6401 Part 4), dropping `.sort({ received_at: -1 })` still passed "the newest notice is the newest". The partner-time index already walks `received_at` descending. The command recording's `latest` find is what went red.
- Source: #6401
