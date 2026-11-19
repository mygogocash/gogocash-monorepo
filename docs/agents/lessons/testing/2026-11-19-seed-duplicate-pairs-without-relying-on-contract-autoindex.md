# Seed limit + 1 duplicate pairs directly without assuming unique indexes in contract stores

- Lesson: Never waive a `limit + 1` duplicate decoy in a port contract by assuming a schema unique index prevents duplicates.
- Why: MongoDB port contract specs connect with `autoIndex: false`, so the contract store never builds the unique index that `#6806` relied on to waive `findExactDestination`.
- Source: #6806 (6806-225b04e)
