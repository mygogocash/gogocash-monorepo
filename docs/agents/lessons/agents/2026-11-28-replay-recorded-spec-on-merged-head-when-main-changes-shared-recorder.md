# Replay the recorded spec on the merged head when main changes the shared recorder

- Lesson: When `main` modifies `recorded-service-call.ts` after a recorded-suite PR's merge base, the merge-of-main check must replay the spec on the merged head rather than relying solely on an unchanged PR diff.
- Why: On `#6907`, `recorded-service-call.ts` changed by `+481/-35` on `main` (`#7003`, `#7046`) after the merge base, so an identical PR diff alone did not prove the recordings still replay.
- Source: #6907 (`notes/reviews/6907-7adfc08.md`)
