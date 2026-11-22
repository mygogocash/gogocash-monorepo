# List store-failure must mock countDocuments first

- Lesson: When `listHealth` races `countCatalogOffers` (countDocuments) with aggregates on the same model, a recorded store-failure step that expects zero driver commands must call `failCalls` on `countDocuments`, not on `aggregate`, because `Promise.all` evaluates `countDocuments` before any aggregate call.
- Why: `failCalls(model, 'aggregate', [1])` lets the first countDocuments succeed, logs commands, and the route returns 200 instead of the recorded 500 with empty commands.
- Source: #6398 Part 4 PR B (involve tracking liveness port)