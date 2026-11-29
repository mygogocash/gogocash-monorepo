# A marker CHECK is false for a NULL kind only when the whole expression is TRUE

- Lesson: Write a marker CHECK as `(<branches>) IS TRUE`, or `COALESCE(<branches>, false)`. An OR of `kind = 'string' AND column IS NOT NULL` branches is NULL, not false, when the kind is NULL and the column is set, and PostgreSQL accepts a NULL check. Pin a refused row that sets the value and leaves the kind NULL.
- Why: In #7225 the `market_kind` and `enabled_kind` checks stored a TH banner marked as having no market. Making each check `true OR ...` then passed every existing test, because none of them inserted that row.
- Source: #7225
