# Re-run a one-connection probe when a mutant swaps two concurrent Mongoose reads

- Lesson: When a review mutant swaps two concurrent Mongoose reads, re-run a one-connection differential probe with the mutant applied before grading a recorded-spec survivor as a gap.
- Why: On #6967 (R4, swapping the failed-tap read and tap-log start), a `find` and `findOne` reached the wire in the same order either way across all 312 MongoDB tests and the probe, so only a stand-in call-order spec could pin them.
- Source: #6967 (`notes/reviews/6967-58d8645.md`)
