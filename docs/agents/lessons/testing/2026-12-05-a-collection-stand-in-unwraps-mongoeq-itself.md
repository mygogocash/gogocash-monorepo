# A collection stand-in unwraps `mongoEq` itself

- Lesson: When a port contract's CI leg runs the real adapter over collection stand-ins and the adapter keeps the service's `mongoEq(...)` wrappers, the stand-in must read a field's `{ $eq: value }` itself. `mongoFilterMatches` throws `does not read $eq`. Unwrap a scalar, date or ObjectId operand into the bare value in the stand-in's own matcher. Refuse an array operand, because `$eq` of an array means something else. Leave `src/test-support/mongo-filter-match.ts` alone in a move: the recordings receipt pins `src/test-support/` byte for byte against the base.
- Why: In #6403 Part 12c-1 the first fake run failed 29 of 53 contract cases with `mongoFilterMatches does not read $eq`. Every one of them reached a `mongoEq` filter from `quest-media-qa.service.ts`. The stand-in's local unwrap fixed all 29, and the shared matcher did not change.
- Source: #6403 Part 12c-1 (the QA status and clean-up behind `QuestMediaQaPort`).
