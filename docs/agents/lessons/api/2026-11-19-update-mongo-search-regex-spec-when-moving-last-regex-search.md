# Update mongo-search-regex.spec.ts when moving the last $regex search out of a service

- Lesson: When moving the last `$regex` search out of a service into a Mongo adapter, update `mongoSearchSources` in `apps/api/src/mongo-search-regex.spec.ts` in the same commit.
- Why: The static guard in `mongo-search-regex.spec.ts` asserts that every file listed in `mongoSearchSources` still calls `escapeRegexLiteral(`.
- Source: #6790 (6790-00eef71)
