# The D11 money vectors survive a double, so check the column type too

- Lesson: When a test proves a Postgres column keeps amounts exactly, round-trip the vectors as text (`col::text`) AND assert the column's type from the catalog: the exact domain, or `numeric` with no type modifier, and nothing `real`, `double precision` or `money`. Compare a domain by `pg_type.typname`, not `format_type`, which adds the schema whenever it is not on the session's `search_path`.
- Why: Every input in `packages/contracts/src/money-vectors.json` is a value a JavaScript double prints, so a `double precision` column gave 69 of the 74 back as the same text; only the five below 0.00001 failed, and only because Postgres prints them as `1e-06` and the like. A `numeric(20,2)` column kept only 8. The first type check here compared `format_type` and saw no domain column at all.
- Source: #6409
