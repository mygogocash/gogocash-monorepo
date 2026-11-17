# A missing $group key differs from null in one stage and merges with it in the next

- Lesson: In a MongoDB `$group` whose `_id` is an object, a field that is missing is left out of the key (`{}`), so a missing value and a null one make two groups; a later `$group` that reads the key back (`'$_id.k'`) merges them into one null group. `$first` of a missing field answers null. So an aggregation port contract seeds every grouping key on every row, and a fake's `$group` pins neither form.
- Why: Probed on MongoDB 8.3.7 while building the #6403 Part 2a aggregation contracts: the same missing and null pair grouped apart in the first stage and together in the second. A contract or fake that pinned either answer would encode server behaviour a Postgres adapter cannot match.
- Source: #6403 Part 2a (`apps/api/src/point/testing/fake-aggregation-model.ts`)
