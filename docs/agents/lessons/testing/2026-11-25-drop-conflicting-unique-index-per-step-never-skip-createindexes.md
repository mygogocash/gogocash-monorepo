# Drop a conflicting unique index only inside the step that needs it

- Lesson: When a decoy needs a state that a production unique index forbids, drop that one index only inside the step that needs it rather than skipping `createIndexes()` for the whole `describe`.
- Why: Skipping `createIndexes()` for the whole `describe` silently drops the collection's other indexes too (`#6893` dropped both `unmapped_rejection_notes` indexes across 57 steps to seed one duplicate key in step 12).
- Source: #6893 (`notes/reviews/6893-e218025.md`)
