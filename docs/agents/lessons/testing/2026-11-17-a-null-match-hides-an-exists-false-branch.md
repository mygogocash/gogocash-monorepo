# A null match hides an $exists false branch

- Lesson: `{ field: null }` matches a missing field as well as a stored null. An `$or` branch `{ field: { $exists: false } }` beside `{ field: null }` has no row that matches only through it. Pin the filter the call sent. A row with the field absent still passes after that branch is deleted.
- Why: The landing-rail backfill is `$or` of absent, null and `''`. Deleting the `$exists: false` branch still wrote the absent row on the fake and on MongoDB, because null matched it. The sent-filter test is what failed.
- Source: #6463
