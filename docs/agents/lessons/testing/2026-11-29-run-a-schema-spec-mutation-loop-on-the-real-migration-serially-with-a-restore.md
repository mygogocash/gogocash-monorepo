# Run a schema-spec mutation loop on the real migration, serially, with a restore in finally

- Lesson: A schema-spec mutation loop is cheap (about 1.6 s per run, 104 mutants in a few minutes): edit the real migration serially (`test:pg` has no migrations-directory override), restore it with `git checkout --` and a blob check in a `finally`, and relax any CHECK that names a column you drop, or the mutant crashes the migration instead of testing the spec.
- Why: The #7222 review ran 104 mutants this way.
- Source: #7222 (`notes/reviews/7222-cd0f6c2.md`)
