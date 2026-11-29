# Insert a schema-spec decoy with only the columns it sets

- Lesson: In a PostgreSQL schema spec, the shared `beforeEach` insert names only the columns that decoy sets. A dropped column then fails the test that lists the columns, by the missing name, instead of failing every test inside the hook.
- Why: A decoy object that named all 34 coupon columns made every drop-column mutant die in `beforeEach` with a redacted SQLSTATE `42703` that did not name the column, so the column test never asserted.
- Source: #7221
