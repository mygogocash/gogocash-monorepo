# A seed row with no `_id` shows a random id when a step updates it

- Lesson: `changedRowsIn` records an UPDATED row with its `_id` (only inserted rows can drop it with `omitInsertedId`). A row seeded with the raw driver and no `_id` gets a random one on every run, so a step that updates it (the mark-read upsert touching an existing row's `updatedAt`) fails on the second replay. Give every seeded row a fixed `_id`, built from what makes it unique (admin, kind and the tail of the item id).
- Why: In #6402 Part 5 the recorded step "the same keys again" passed when it was recorded and failed the next run with two different `$oid` values. A fixed id made it identical on every run.
- Source: #6402 Part 5 (`admin-notification.recorded.mongo.spec.ts`, `readRow`)
