# Derive per-suite test:mongo counts from plain unit runs and the MongoDB run total

- Lesson: Because `test:mongo` deletes its Jest JSON report inside the temporary data directory it removes, collect non-MongoDB spec counts from plain `npm test -w gogocash-api -- <spec>` and derive the MongoDB spec count from the `test:mongo` run total.
- Why: On `#7108`'s re-check, running the non-MongoDB specs with `npm test` (`58 + 7 + 6`) isolated the remaining tests out of the `637` total.
- Source: #7108 (`notes/reviews/7108-50788e2.md`)
