# Fingerprint a directory tree from a sorted listing, not raw find order

- Lesson: Compute a directory tree's fingerprint from a sorted path listing before running `stat` or `shasum`, never by piping `find ... -exec stat {} +` directly into `shasum`.
- Why: On #6979 round-2 re-check, `find ... -exec stat {} + | shasum` produced two different hashes back-to-back with no edits in between.
- Source: #6979 (`notes/reviews/6979-75a2933.md`)
