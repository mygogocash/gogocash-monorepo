# Store updateOne scope decoys before the target and sorting before it in the filter index

- Lesson: For an `updateOne` port method, store each scope decoy before the target row and give it a value that sorts before the target in the filter's index.
- Why: `updateOne` modifies only the first matching row; on `#7123`, `{}` and a pattern-read slug passed "changes only the matching region" because the target was stored first, and `$in` died only because `other` sorts before `sea`.
- Source: #7123 (`notes/reviews/7123-88196d0.md`)
