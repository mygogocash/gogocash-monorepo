# Give each column of a compound unique key a kept pair that differs only in that column

- Lesson: Give each column of a compound unique key a kept pair that differs only in that column, and check "column in key" on the key part of pg_get_indexdef only (cut at " WHERE ").
- Why: #6748: (user_id) in place of (user_id, idempotency_key) passed the key spec and the doc check, because idempotency_key is in the WHERE.
- Source: #6748 ([6748-6a1aa58])
