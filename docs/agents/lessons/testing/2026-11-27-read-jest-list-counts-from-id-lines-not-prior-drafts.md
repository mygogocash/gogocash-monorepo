# Count list answers from Jest diff _id lines rather than carrying prior draft counts

- Lesson: Read a list answer's row count from the `"_id"` lines in Jest's diff and a `toBeUndefined` answer from its `Received` line rather than carrying counts forward from an earlier draft or neighbouring mutant.
- Why: #6916 round 9 quoted stale row counts (11, 10, 1) where the actual head gave 16, 9, and 2.
- Source: #6916 (`notes/reviews/6916-41dd9fd.md`)
