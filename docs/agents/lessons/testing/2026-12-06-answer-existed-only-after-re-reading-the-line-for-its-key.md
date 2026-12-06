# Answer "existed" after a duplicate key only when a re-read finds the line for that key

- Lesson: A write-once helper that maps a duplicate-key error to "already existed" re-reads the record by the key it promises (owner and idempotency key) and rethrows when the re-read finds nothing, because a duplicate on another unique index (the document's `_id` is another row's) says nothing about that key. The in-memory fake keeps MongoDB's unique `_id` on every collection so the case can be seeded, and the contract seeds a holder of the `_id` under a different key.
- Why: On #8032 `createLineOnce` outside a run answered `'existed'` for any code 11000, so a document carrying another line's `_id` reported a line for a key that had none and a caller could skip the reversal write. The fake had no `_id` index and stored the second row, so the case could not even be set up until the index was added.
- Source: #8032 fix round 3
