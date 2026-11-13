# A query `$type: 'object'` also matches a list that holds an object: test the exact type with `$expr`

- Lesson: In a `$match` or `find` filter, `{ field: { $type: 'object' } }` is true for an array that contains an object, because query operators apply to array elements. Before `$objectToArray` (or any stage that needs a document), test the exact type with the aggregation operator: `{ $match: { $expr: { $eq: [{ $type: '$field' }, 'object'] } } }`.
- Why: In #2229 the field census passed its stub-backed unit spec and then failed on a real replica set with `$objectToArray requires a document input, found: array` on a balance stored as `[[{ amount: 0 }]]`. A real-Mongo spec with oddly shaped rows is the only thing that sees this, and the shapes it failed on are the ones a census exists to survive.
- Source: #2229 (`minimise-usermycashbacks.mongo.spec.ts`)
