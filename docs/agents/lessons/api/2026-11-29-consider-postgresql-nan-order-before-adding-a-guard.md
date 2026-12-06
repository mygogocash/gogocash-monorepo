# Consider PostgreSQL NaN order before adding a guard

- Lesson: When a float8 rule already rejects values at or above a finite threshold, check whether it already rejects NaN.
- Why: PostgreSQL ranks float8 NaN above finite numbers. The extra NaN predicate in #7223 made no difference to the accepted rows.
- Source: #7223
