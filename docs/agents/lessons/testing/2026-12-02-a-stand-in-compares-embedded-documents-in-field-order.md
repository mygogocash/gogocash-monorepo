# A stand-in compares embedded documents in field order

- Lesson: A collection stand-in that evaluates `$eq` must compare an embedded document field by field in stored order, not with `isDeepStrictEqual`, and the shared contract needs a reordered-fields case that both legs run.
- Why: MongoDB's aggregation `$eq` treats `{ a, b }` and `{ b, a }` as different, `isDeepStrictEqual` does not, so the #7387 stand-in let a guarded update land that MongoDB refuses.
- Source: #7387
