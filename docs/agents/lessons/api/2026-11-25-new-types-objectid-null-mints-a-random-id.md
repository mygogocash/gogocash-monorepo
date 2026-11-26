# Never pass null to new Types.ObjectId because bson mints a random id

- Lesson: Guard nullable values before calling `new Types.ObjectId(...)` (or `oid()`), and test dropping that null check with a mutant.
- Why: In `bson`, `new Types.ObjectId(null)` does not throw — it mints a fresh random id, so dropping a null check silently stores a random id instead of failing.
- Source: #7009 (`notes/reviews/7009-7cdd589.md`)
