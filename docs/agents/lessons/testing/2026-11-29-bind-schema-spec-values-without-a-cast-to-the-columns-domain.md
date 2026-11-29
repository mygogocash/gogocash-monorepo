# Bind schema-spec values without a cast to the column's domain

- Lesson: Bind a schema spec's test values without a cast to the column's domain: a `$n::exact_decimal` cast enforces the domain's CHECK itself, so NaN and Infinity were refused even with the column changed to `numeric`.
- Why: All 18 tests of the #7222 schema spec stayed green with `cashback_rate` as `numeric` or `double precision`.
- Source: #7222 (`notes/reviews/7222-cd0f6c2.md`)
