# Re-run earlier answer-level kills after a fix round adds a per-step reset

- Lesson: After a fix round adds a per-step reset to a recorded suite, re-run the earlier answer-level kills against the updated suite.
- Why: Decoys that depended on leaked state vanish, and write-key mutants (such as dropping `_id`) fall back to command-only (`#6895` `B04` and `D03`–`D06` went from answer kills at `796270f` to command-only at `e734da2`).
- Source: #6895 (`notes/reviews/6895-e734da2.md`)
