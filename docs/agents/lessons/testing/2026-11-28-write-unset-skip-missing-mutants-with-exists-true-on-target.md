# Write an $unset skip-missing mutant as the write filter plus target $exists true

- Lesson: For an `$unset` of a missing field, write the skip-missing mutant as the write's own filter combined with `<target>: { $exists: true }`.
- Why: On `#6895`, the prior table omitted mutants for `$unset` targets; adding `<target>: { $exists: true }` (`OWN7`, `OWN8`) proved both die by an answer at steps 26 and 73.
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)
