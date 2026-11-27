# Seed all selected fields plus an excluded field to catch narrowed projections

- Lesson: Do not rely on `expectExactPortRow` against sparse seeds to pin projections; ensure at least one returned row populates every field in the `select` list plus one field outside it.
- Why: Against sparse seeds on #6923, three narrowed public projections passed all 28 MongoDB contract tests and were caught only by recorded answers.
- Source: #6923 (`notes/reviews/6923-50d050e.md`)
