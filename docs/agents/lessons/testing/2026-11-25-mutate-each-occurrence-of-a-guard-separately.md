# Mutate each occurrence of a repeated guard separately, not all at once

- Lesson: Mutate each occurrence of a repeated guard separately rather than removing all occurrences in one mutant.
- Why: On `#7003`, removing both `!process.env.CI` checks at once was killed, while removing only the check on the majority path survived.
- Source: #7003 (`notes/reviews/7003-8c91f5a.md`)
