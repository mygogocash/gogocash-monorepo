# Recorded suites need single-predicate decoys, Map-aware command logs, and watched outbox effects

- Lesson: Seed decoys that differ in one filter/sort/gate predicate at a time so mutations flip the returned answer, convert MongoDB driver `Map` sort values in `plainCommand`, and watch every collection the service writes (`quest_outbox` here).
- Why: Without single-predicate decoys (like `cap - 1` or a non-`:vN` legacy outbox row), dropped predicates and widened regexes only show up in command logs or ObjectId counter shifts; without `Map` handling in `plainCommand`, recorded `sort` fields collapse to `{}`.
- Source: #6902 (`apps/api/src/partner/partner.recorded.mongo.spec.ts`)
