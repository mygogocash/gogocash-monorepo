# Compare a Mongo index key by its entries in order, never with `isDeepStrictEqual` on the objects

- Lesson: When code checks that an index exists before it runs a read (an "index ready" gate or a migration's "already there" check), compare `Object.entries(index.key)` with the wanted key's entries, so the field order counts, and also refuse a partial, sparse, hidden, unique or TTL index. Pin a test with the same fields in another order.
- Why: `isDeepStrictEqual({ channel: 1, event_key: 1 }, { event_key: 1, channel: 1 })` is true, so a gate would call `{ channel, event_key, createdAt }` ready for a read whose prefix it cannot serve, and the "index-backed" read scans the ledger.
- Source: #5723 slice 2.3 (`email-count-index.migration.ts`, caught by the service spec's field-order case)
