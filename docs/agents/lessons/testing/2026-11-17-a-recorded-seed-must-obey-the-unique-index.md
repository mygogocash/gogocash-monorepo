# A recorded seed must obey the collection's unique index

- Lesson: In a `*.recorded.mongo.spec.ts`, call `createIndexes()` for every model it seeds (the contract specs already do), and give an in-memory fake the same unique key, so a seed the real collection could not hold is refused when the spec is written. A legacy row with no `source` is the second row a card may have beside its Involve row.
- Why: The saved #6463 Part 5 recorded spec called only `createCollection()` and seeded two `involve` rows for offer 2001. The unique `{ source, offer_id }` index forbids that pair, so the recordings pinned a dataset production cannot reach. Nothing failed, because the replay of an impossible state is just as green.
- Source: #6463
