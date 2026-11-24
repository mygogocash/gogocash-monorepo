# The driver stores an undefined field as null

- Lesson: A row a shared contract stores with a key whose value is `undefined` reaches MongoDB as that key with null (the driver's default `ignoreUndefined: false`), while an in-memory fake keeps it as no value, so the two runs test different rows: null matches `{ f: null }` and `$in: [null, ...]` like a missing field does, but differs for `$exists`, for exact key checks and for any read that answers the field. Drop the undefined keys before the harness stores a row, and build "no such field" rows by leaving the key out.
- Why: on the test replica set (MongoDB 8.3.7) `insertOne({ _id: 1, a: undefined })` reads back `{ _id: 1, a: null }`. The #6404 Part 1b member-read contract builds rows without a member link or an environment from one helper, which now drops undefined keys.
- Source: #6404 (Part 1b)
