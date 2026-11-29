# Let a schema-spec mutant die on an assertion, not in a hook or by a thrown SQLSTATE

- Lesson: Insert a schema spec's `beforeEach` decoy with only the columns it sets, run the catalog tests without the shared `beforeEach` that inserts a full row, and wrap an insert that a mutant should refuse in the `refused()` helper (expect no SQLSTATE), so that a mutant fails by an answer.
- Why: In #7221 a decoy naming all 34 columns made every drop-column mutant die in the hook with a redacted 42703, so the named column test never asserted. #7230 hit the same gap a second time: mutants that dropped a column or gave a marker a default died in the hook with a redacted `42703` or a `23514`. In #7228 the `sort_order` mutant's named test crashed on 22P02 instead of failing by an answer.
- Source: #7221 (`notes/reviews/7221-040ea7d.md`); also #7228 and #7230
