# The shared filter matcher reads a string bound as no match

- Lesson: `mongoFilterMatches` (`test-support/mongo-filter-match.ts`) compares only two dates or two numbers under `$gt`, `$gte`, `$lt` and `$lte`, and answers no match for two strings, where MongoDB compares them. A fake that answers a filter with a string bound (`legacy_point_payout_key: { $type: 'string', $gt: '' }`) must read it itself, or it finds no row at all and every contract test fails for the fake's reason. Rewrite only the bound the adapter sends (`$gt: ''` beside `$type: 'string'` is `$ne: ''`) and throw on any other string bound, so a mutant that changes the bound still fails loudly.
- Why: The purchase-point scan of #6401 Part 10b spreads the purchase writer's ready filter, which holds that bound. Without the rewrite the CI fake would have listed no purchase, so the decoy tests could never show a dropped predicate.
- Source: #6401 (Part 10b, `apps/api/src/tasks/tasks.port.contract.fake.spec.ts`)
