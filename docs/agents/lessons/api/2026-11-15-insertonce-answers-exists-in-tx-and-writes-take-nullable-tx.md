# `insertOnce` returns exists inside a run and write ports take `tx: TransactionToken | null`

- Lesson: Make `insertOnce` return `{ row, created: false }` when the key already exists (throwing only on a store duplicate from a lost race), and type writes that work both inside and outside transactions with `tx: TransactionToken | null`, never optional `tx?`.
- Why: Throwing when an existing row is seen inside a transaction aborts idempotent outbox replays across seven collections, while optional `tx?` lets a caller inside `run` omit the token and commit outside the transaction.
- Source: #6557
