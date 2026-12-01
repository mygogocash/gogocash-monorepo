# Normalize duplicates at every transaction-bound write

- Lesson: Give every MongoDB port write inside a run, including append-only inserts, a duplicate-key catch that throws `duplicateIn(tx, error)`. Pin the error inside the callback and a swallowed duplicate that ends the run after one attempt.
- Why: `TransactionPort.run` can normalize a raw duplicate that escapes the callback. If the callback swallows it, only the adapter catch can poison the token and prevent a retry.
- Source: #7278
