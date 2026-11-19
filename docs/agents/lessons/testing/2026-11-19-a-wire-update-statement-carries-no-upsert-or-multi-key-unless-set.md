# A recorded update shows upsert and multi as false, but the wire statement carries neither key

- Lesson: A command pin for an `updateOne` expects the statement's keys to be exactly `q` and `u`: the driver leaves `upsert` and `multi` out unless the code sets them (the server reads both as false), while a command recording may print `"upsert":false,"multi":false` because the recorder fills them in. Assert `Object.keys(statement)`, and pin `q` and `u` with `JSON.stringify` (the `updatedAt` the model adds replaced by a placeholder), so an added `{ upsert: true }` or a reordered filter fails.
- Why: #6466 Part 6's first command pins took `['q', 'u', 'upsert', 'multi']` from the conversion-ingest recordings and failed 7 of 7 on MongoDB 8.3.7: the driver had sent `{ q, u }` for every stamp.
- Source: #6466 Part 6
