# Wrap string values in $literal inside pipeline-update mutants

- Lesson: When writing an aggregation-pipeline update mutant, wrap every string literal (especially hashes or values that can start with `$`) in `{ $literal: ... }`.
- Why: A bcrypt hash begins with `$`, so an unwrapped hash inside a `$set` pipeline stage is parsed as a MongoDB field path and drops or corrupts the stored password (`#7105` `M37` died for the wrong reason at step 501 until wrapped in `$literal`).
- Source: #7105 (`notes/reviews/7105-ccc558d.md`)
