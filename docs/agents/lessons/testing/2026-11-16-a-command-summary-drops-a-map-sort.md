# A command summary drops a Map sort

- Lesson: When a recorded Mongo command shows `sort: {}` but the rows come back sorted, read `command.sort` as a `Map` before `Object.entries`. Pin the sort in a command test that does that. Do not treat the empty object as proof the query has no sort.
- Why: The Node driver hands `sort` over as a `Map`. `Object.entries` on a `Map` is empty, so `summarizeMongoCommand` records `{}`. Dropping `.sort()` still matches that recording. The list order can catch it only when the stored order differs from the sort.
- Source: #6399 Part 6 (`user-identity.mongo.adapter.ts` `listForUser`, `user-identity.port.contract.mongo.spec.ts`)
