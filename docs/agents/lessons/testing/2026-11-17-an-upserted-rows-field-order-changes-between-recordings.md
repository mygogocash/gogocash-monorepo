# An upserted row's field order changes between recordings, so sort that row effect's keys

- Lesson: When a recorded step upserts a row, MongoDB lays out the fields of the row it creates in an order of its own, and the order changes from run to run. The replay compares objects without regard to key order, so it stays green, but two recordings of the same code differ in their bytes. Wrap that collection's `changedRowsIn` effect so it returns its keys sorted, and omit the server-drawn `_id` as well.
- Why: In #6465 Part 2 the Xtra click is an upsert on `deeplinks`. Re-recording the same spec in another time zone changed 5 of 108 files, only in the order of `offer_id`, `merchant_id` and `source`, which would have made a byte-identical re-record proof fail for no real reason. After the sort, two from-scratch recordings in two zones were byte-identical.
- Source: #6465 Part 2 (`apps/api/src/involve/involve-mint.recorded.mongo.spec.ts`, `withSortedKeys`)
