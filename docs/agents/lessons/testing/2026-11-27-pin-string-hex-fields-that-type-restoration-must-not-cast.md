# Pin String hex-id fields that a type-restoring helper must leave as strings

- Lesson: In tests for a helper that restores ObjectId/Date types on a returned row, seed a `String` schema path holding a 24-hex id and assert it stays a string.
- Why: On #6925, tests checked only ObjectId paths, so adding `referred_by` (a String hex id) to the restore list passed every suite.
- Source: #6925 (`notes/reviews/6925-442acd6.md`)
