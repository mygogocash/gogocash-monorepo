# Mutate both guards together when a refusal sits behind a read check and a write filter

- Lesson: To turn red a refusal test guarded by both a read-side check and a write filter, mutate both guards for that kind in one mutant instead of one at a time.
- Why: On #6960, mutant M01 (dropping the write guard on conversions alone) kept the pre-stamp withdrawal twin green at 409; only mutant M25 (dropping both the read-side refusal and the write guard) turned it red.
- Source: #6960 (`notes/reviews/6960-783e972.md`)
