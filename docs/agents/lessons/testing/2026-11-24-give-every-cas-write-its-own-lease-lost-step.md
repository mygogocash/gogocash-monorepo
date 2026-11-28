# Give every CAS write its own lease-lost step, including error paths

- Lesson: Add a dedicated lease-lost recorded step for every compare-and-set write, including error and quarantine paths.
- Why: #6968 pinned lease loss on the transaction, outside-transaction, superseded and retry writes, but omitted the quarantine write, so dropping its `lease_token` predicate changed no row.
- Source: #6968 (`notes/reviews/6968-7a3f7d0.md`)
